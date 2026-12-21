import { expect, test, type Page } from '@playwright/test'
import type { DockerOperation, DockerStatus } from '../src/dockerApi'

const token = '0'.repeat(64)
const context = 'container-local'
const socket = `/private/tmp/Application Support/Container/${'local-'.repeat(8)}docker.sock`
const imageId = `sha256:${'a'.repeat(64)}`

async function setup(page: Page) {
  const status: DockerStatus = {
    running: true, context, socket, client: '28.1.0', engine: '28.0.4', api: '1.48', compose: '2.35.0', buildx: '0.22.0',
    containers: [
      { id: 'c1', name: 'shop-web-1', image: 'web:v2', state: 'running', status: 'Up 3 minutes', ports: '127.0.0.1:8181->80/tcp', project: 'shop', service: 'web' },
      { id: 'c2', name: 'shop-web-2', image: 'web:v2', state: 'exited', status: 'Exited (0)', ports: '', project: 'shop', service: 'web' },
      { id: 'c3', name: 'shop-dev-db', image: 'db:v1', state: 'running', status: 'Up', ports: '', project: 'shop-dev', service: 'db' },
      { id: 'c4', name: 'standalone', image: 'alpine', state: 'created', status: 'Created', ports: '' },
    ],
    images: [{ id: imageId, tags: ['web:v2', 'web:latest'], size: 2048 }],
    volumes: [{ name: 'shop-data', driver: 'local' }],
    networks: [{ id: 'n1', name: 'bridge', driver: 'bridge' }, { id: 'n2', name: 'shop_default', driver: 'bridge' }],
  }
  const data: Record<string, unknown> = {
    overview: { status: 'running', host: { architecture: 'amd64' } },
    containers: [{ id: 'native-only', state: 'running' }], images: [], volumes: [], stats: [], disk: {}, operations: { result: 'hw.logicalcpu: 8' },
  }
  const writes: DockerOperation[] = []
  await page.addInitScript(() => {
    let copied = ''
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => { copied = text }, readText: async () => copied,
    } })
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/'.length)
    if (request.headers().authorization !== `Bearer ${token}`) return route.fulfill({ status: 401, json: { error: '未授权' } })
    if (path !== 'docker') return route.fulfill({ json: data[path] ?? {} })
    if (request.method() === 'GET') return route.fulfill({ json: status })
    const body = request.postDataJSON()
    writes.push(body)
    if (body.action === 'start' || body.action === 'stop') status.running = body.action === 'start'
    const container = status.containers.find(item => item.id === body.id)
    if (container && body.action === 'containerStop') container.state = 'exited'
    if (container && body.action === 'containerStart') container.state = 'running'
    if (body.action === 'containerDelete') status.containers = status.containers.filter(item => item.id !== body.id)
    if (body.action === 'imageDelete') status.images = status.images.filter(item => item.id !== body.id)
    if (body.action === 'volumeDelete') status.volumes = status.volumes.filter(item => item.name !== body.id)
    if (body.action === 'networkDelete') status.networks = status.networks.filter(item => item.id !== body.id)
    return route.fulfill({ json: { result: body.action === 'logs' ? `logs for ${body.id}\n<main>ok</main>` : '' } })
  })
  await page.goto(`/#${token}`)
  await expect(page.getByRole('heading', { name: '运行概览' })).toBeVisible()
  const nav = page.getByRole('navigation', { name: '主导航' })
  if (!await nav.isVisible()) await page.getByRole('button', { name: '切换导航' }).click()
  const open = () => nav.getByRole('button', { name: /Docker/ }).click()
  return { open, status, writes }
}

function switchTo(page: Page, name: string) {
  return page.getByRole('group', { name: 'Docker 资源类型' }).getByRole('button', { name, exact: true }).click()
}

async function confirm(page: Page, action: string) {
  const dialog = page.getByRole('dialog', { name: action })
  await dialog.getByRole('button', { name: `确认${action}` }).click()
  await expect(dialog).toHaveCount(0)
}

test('本机 Docker 引擎独立启停，所有示例使用专用上下文', async ({ page }) => {
  const { open, status, writes } = await setup(page)
  status.running = false
  await open()
  const dialog = page.getByRole('dialog')
  const start = page.getByRole('button', { name: '启动 Docker 引擎', exact: true })
  await expect(start).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  for (const value of [context, socket, status.client!, status.engine!, status.api!, status.compose!, status.buildx!]) {
    await expect(page.getByText(value, { exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: '复制API Socket' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(socket)
  await page.getByRole('button', { name: '命令示例' }).click()
  for (const command of await dialog.locator('code').allTextContents()) expect(command).toMatch(/^docker --context container-local /)
  await dialog.getByRole('button', { name: '复制启动 Compose 项目' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`docker --context ${context} compose up -d`)
  await page.keyboard.press('Escape')
  await start.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(writes).toEqual([])
  await start.click()
  await confirm(page, '启动 Docker 引擎')
  await expect(page.getByRole('table', { name: 'Docker 容器' })).toBeVisible()
  await expect(page.getByText('native-only')).toHaveCount(0)
  await page.getByRole('button', { name: '停止 Docker 引擎' }).click()
  await confirm(page, '停止 Docker 引擎')
  await expect(start).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  expect(writes).toEqual([{ action: 'start', confirmed: true }, { action: 'stop', confirmed: true }])
})

test('全局和工作区刷新都读取引擎状态，上下文不可用时不显示默认引擎命令', async ({ page }) => {
  const { open, status, writes } = await setup(page)
  status.running = false
  status.reason = '专用上下文尚未创建'
  status.context = 'default'
  await open()
  await expect(page.getByRole('alert')).toContainText(status.reason)
  await expect(page.getByRole('button', { name: '命令示例' })).toHaveCount(0)
  status.running = true
  status.context = context
  delete status.reason
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Docker 容器' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await switchTo(page, '镜像')
  status.images = [{ id: imageId, tags: [], size: 0 }]
  await page.getByRole('button', { name: '刷新 Docker 状态' }).click()
  await expect(page.getByRole('table', { name: 'Docker 镜像' })).toContainText('无标签')
  expect(writes).toEqual([])
})

test('Compose 项目按名称精确分组，可筛选成员、查看日志并逐个操作容器', async ({ page }) => {
  const { open, writes } = await setup(page)
  await open()
  await switchTo(page, 'Compose 项目')
  await expect(page.getByText(`docker --context ${context} compose up -d`)).toBeVisible()
  await page.getByRole('searchbox').fill('WEB')
  const group = page.getByRole('row').filter({ hasText: 'shop' })
  await expect(group).toHaveCount(1)
  await expect(group).toContainText('1 / 2')
  await expect(group.getByRole('cell', { name: 'web', exact: true })).toBeVisible()
  await group.getByRole('button', { name: '查看容器' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByRole('button', { name: '未运行', exact: true }).click()
  await page.getByRole('searchbox').fill('8181')
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(4)
  await page.getByRole('searchbox').fill('8181')
  const row = page.getByRole('row').filter({ hasText: 'shop-web-1' })
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(row.getByRole('button', { name: /删除/ })).toHaveCount(0)
  expect(writes).toEqual([])
  await row.getByRole('button', { name: '日志' }).click()
  await expect(page.getByRole('dialog').locator('pre')).toHaveText('logs for c1\n<main>ok</main>')
  await page.keyboard.press('Escape')
  for (const action of ['重启', '停止', '启动', '停止']) {
    await row.getByRole('button', { name: action }).click()
    await confirm(page, `${action}容器`)
  }
  await row.getByRole('button', { name: /删除容器/ }).click()
  await confirm(page, '删除容器')
  await expect(row).toHaveCount(0)
  expect(writes).toEqual(['logs', 'containerRestart', 'containerStop', 'containerStart', 'containerStop', 'containerDelete']
    .map(action => ({ action, id: 'c1', confirmed: true })))
})

test('窄屏深色可搜索并确认删除镜像、卷和自定义网络，内置网络不可删除', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const { open, status, writes } = await setup(page)
  status.containers[0].image = 'registry.example.com/' + 'a'.repeat(120)
  await open()
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  for (const [tab, query, name] of [['镜像', 'latest', 'web:v2'], ['存储卷', 'data', 'shop-data'], ['网络', 'default', 'shop_default']]) {
    await switchTo(page, tab)
    await page.getByRole('searchbox').fill(query)
    await page.getByRole('button', { name: `删除${tab} ${name}` }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(name)
    if (tab === '镜像') await expect(dialog).toContainText(imageId)
    if (tab === '存储卷') await expect(dialog).toContainText('永久删除')
    await confirm(page, `删除${tab}`)
    await expect(page.getByText(`没有匹配的${tab}`)).toBeVisible()
  }
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(page.getByText('内置网络')).toBeVisible()
  await expect(page.getByRole('button', { name: /删除网络/ })).toHaveCount(0)
  expect(writes).toEqual([
    { action: 'imageDelete', id: imageId, confirmed: true }, { action: 'volumeDelete', id: 'shop-data', confirmed: true },
    { action: 'networkDelete', id: 'n2', confirmed: true },
  ])
})

test('状态请求失败可重试，写入期间锁定弹窗，失败后仅手动重试', async ({ page }) => {
  const { open, status, writes } = await setup(page)
  status.containers = []
  await page.route('**/api/docker', route => route.fulfill({ status: 503, json: { error: '无法读取引擎' } }), { times: 1 })
  await open()
  await expect(page.getByRole('alert')).toContainText('无法读取引擎')
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.getByText('暂无容器')).toBeVisible()
  const gate = Promise.withResolvers<void>()
  await page.route('**/api/docker', async route => {
    await gate.promise
    await route.fulfill({ status: 409, json: { error: '引擎忙' } })
  }, { times: 1 })
  await page.getByRole('button', { name: '停止 Docker 引擎' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认停止 Docker 引擎' }).click()
  await expect(dialog.getByRole('button', { name: '正在执行…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  gate.resolve()
  await expect(dialog.getByRole('alert')).toContainText('引擎忙')
  expect(writes).toEqual([])
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(page.getByRole('button', { name: '启动 Docker 引擎' })).toBeVisible()
  expect(writes).toEqual([{ action: 'stop', confirmed: true }])
})
