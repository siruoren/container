import { expect, test, type Page } from '@playwright/test'
import type { DockerOperation, DockerStatus } from '../src/dockerApi'

const token = '0'.repeat(64)
const context = 'container-intel'
const socket = `unix:///private/tmp/Application Support/Container/${'local-'.repeat(8)}docker.sock`
const imageId = `sha256:${'a'.repeat(64)}`

async function setup(page: Page) {
  const status: DockerStatus = {
    running: true, runtime: 'Apple container', context, socket, client: '28.1.0', api: '1.47', compose: '2.35.0', buildx: '0.22.0',
    containers: [
      { id: 'shop-web-1', name: 'shop-web-1', image: 'web:v2', state: 'running', status: 'Up', ports: '8181→80/tcp', project: 'shop', service: 'web' },
      { id: 'shop-web-2', name: 'shop-web-2', image: 'web:v2', state: 'exited', status: 'exited', ports: '', project: 'shop', service: 'web' },
      { id: 'shop-dev-db', name: 'shop-dev-db', image: 'db:v1', state: 'running', status: 'Up', ports: '', project: 'shop-dev', service: 'db' },
      { id: 'native-web', name: 'native-web', image: 'alpine', state: 'running', status: 'Up', ports: '' },
    ],
    images: [{ id: imageId, tags: ['web:v2', 'web:latest'], size: 2048 }],
    volumes: [{ name: 'shop-data', driver: 'local' }],
    networks: ['default', 'shop_default'].map(name => ({ id: name, name, driver: 'bridge' })),
  }
  // 两套 API 从同一批资源生成各自的列表，断开 Docker API 后原生资源仍在。
  const data: Record<string, unknown> = {
    overview: { status: 'running', host: { architecture: 'amd64', operatingSystem: 'macOS 26.0' } },
    get containers() {
      return status.containers.map(({ id, state, image, project, service, ports }) => ({
        id, image, state: state === 'running' ? 'running' : 'stopped',
        labels: project ? { 'com.docker.compose.project': project, 'com.docker.compose.service': service } : {},
        ports: ports ? [{ hostPort: 8181, containerPort: 80, proto: 'tcp' }] : [],
      }))
    },
    get images() { return status.images.flatMap(item => item.tags.map(name => ({ name, digest: item.id, size: item.size }))) },
    get volumes() { return status.volumes },
    get networks() {
      return status.networks.map(({ id }) => ({ id, configuration: { labels: id === 'default' ? { 'com.apple.container.resource.role': 'builtin' } : {} } }))
    },
    stats: [], disk: {}, operations: { result: 'hw.logicalcpu: 8' },
  }
  let reads = 0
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
    if (request.method() === 'GET') {
      reads++
      return route.fulfill({ json: status.running ? status : { ...status, api: undefined, containers: [], images: [], volumes: [], networks: [] } })
    }
    const body = request.postDataJSON()
    writes.push(body)
    if (body.action === 'start' || body.action === 'stop') status.running = body.action === 'start'
    const container = status.containers.find(item => item.id === body.id)
    if (container && body.action === 'containerStop') Object.assign(container, { state: 'exited', status: 'exited' })
    if (container && body.action === 'containerStart') Object.assign(container, { state: 'running', status: 'Up' })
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
  return { open, status, writes, nav, reads: () => reads }
}

function switchTo(page: Page, name: string) {
  return page.getByRole('group', { name: '共享资源类型' }).getByRole('button', { name, exact: true }).click()
}

async function confirm(page: Page, action: string) {
  const dialog = page.getByRole('dialog', { name: action })
  await dialog.getByRole('button', { name: `确认${action}` }).click()
  await expect(dialog).toHaveCount(0)
}

test('Docker API 仅控制连接，示例使用 container-intel，断开后原生容器继续运行', async ({ page }) => {
  const { open, status, writes, nav } = await setup(page)
  status.running = false
  await open()
  const dialog = page.getByRole('dialog')
  const connect = page.getByRole('button', { name: '连接 Docker API', exact: true })
  await expect(connect).toBeVisible()
  await expect(page.getByText('API 未连接')).toBeVisible()
  await expect(page.getByText(status.runtime, { exact: true })).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await page.getByText('连接详情与版本').click()
  for (const value of [context, socket, status.client!, status.compose!, status.buildx!]) {
    await expect(page.getByText(value, { exact: true })).toBeVisible()
  }
  await page.getByRole('button', { name: '复制API Socket' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(socket)
  await page.getByRole('button', { name: '命令示例' }).click()
  await expect(dialog).toContainText(`docker --context ${context} compose ls --all`)
  for (const command of await dialog.locator('code').allTextContents()) expect(command.startsWith(`docker --context ${context} `)).toBe(true)
  await dialog.getByRole('button', { name: '复制启动 Compose 项目' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`docker --context ${context} compose up -d`)
  await page.keyboard.press('Escape')
  await connect.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(writes).toEqual([])
  await connect.click()
  await confirm(page, '连接 Docker API')
  await expect(page.getByText('API 已连接')).toBeVisible()
  await expect(page.getByText(status.api!, { exact: true })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Compose 项目' })).toBeVisible()
  await switchTo(page, '容器')
  await expect(page.getByRole('row').filter({ hasText: 'native-web' })).toContainText('运行中')
  await page.getByRole('button', { name: '断开 Docker API' }).click()
  await expect(dialog).toContainText('继续运行')
  await confirm(page, '断开 Docker API')
  await expect(connect).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  expect(writes).toEqual([{ action: 'start', confirmed: true }, { action: 'stop', confirmed: true }])
  await nav.getByRole('button', { name: '容器', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: 'native-web' })).toContainText('运行中')
})

test('全局和工作区刷新都读取 API 状态，上下文不可用时不显示命令', async ({ page }) => {
  const { open, status, writes } = await setup(page)
  status.running = false
  status.reason = '本机上下文尚未创建'
  status.context = 'default'
  await open()
  await expect(page.getByRole('alert')).toContainText(status.reason)
  await expect(page.getByRole('button', { name: '命令示例' })).toHaveCount(0)
  status.running = true
  status.context = context
  delete status.reason
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Compose 项目' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await switchTo(page, '镜像')
  status.images = [{ id: imageId, tags: [], size: 0 }]
  await page.getByRole('button', { name: '刷新 Docker 状态' }).click()
  await expect(page.getByRole('table', { name: '镜像' })).toContainText('无标签')
  expect(writes).toEqual([])
})

test('可见时同步资源并保留筛选，隐藏或离开页面后暂停轮询', async ({ page }) => {
  await page.clock.install()
  const { open, status, reads, nav } = await setup(page)
  await open()
  await switchTo(page, '容器')
  await page.getByRole('searchbox').fill('native')
  const rows = page.locator('tbody tr')
  await expect(rows).toHaveCount(1)
  const before = reads()
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }))
  status.containers.push({ id: 'native-db', name: 'native-db', state: 'created', image: 'db:v1', status: 'created', ports: '' })
  await page.clock.fastForward(10_000)
  expect(reads()).toBe(before)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(rows).toHaveCount(2)
  status.containers.pop()
  const connection = page.getByRole('button', { name: '断开 Docker API', exact: true })
  await connection.focus()
  await page.clock.fastForward(10_000)
  await expect(rows).toHaveCount(1)
  await expect(connection).toBeFocused()
  await expect(page.getByRole('searchbox')).toHaveValue('native')
  await nav.getByRole('button', { name: '容器', exact: true }).click()
  await expect(page.getByRole('heading', { name: /^容器/ })).toBeVisible()
  const after = reads()
  await page.clock.fastForward(10_000)
  expect(reads()).toBe(after)
})

test('原生列表轮询期间删除容器，立即更新两处列表，Docker 只重新查询一次', async ({ page }) => {
  await page.clock.install()
  const { open, nav, reads, status } = await setup(page)
  const native = nav.getByRole('button', { name: '容器', exact: true })
  await expect(native.locator('small')).toHaveText('4')
  await open()
  await switchTo(page, '容器')
  await page.getByRole('button', { name: '删除容器 shop-web-2' }).click()
  const before = reads()
  const stale = status.containers.map(({ id, image }) => ({ id, image, state: 'stopped' }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/containers', async route => {
    await pending
    await route.fulfill({ json: stale })
  }, { times: 1 })
  const poll = page.waitForRequest('**/api/containers')
  await page.clock.fastForward(10_000)
  await poll
  try {
    await confirm(page, '删除容器')
    await expect(page.locator('tbody tr')).toHaveCount(3)
  } finally { release() }
  await expect(native.locator('small')).toHaveText('3')
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled()
  expect(reads()).toBe(before + 1)
  await native.click()
  await expect(page.getByRole('row').filter({ hasText: 'native-web' })).toContainText('运行中')
  await expect(page.getByText('shop-web-2', { exact: true })).toHaveCount(0)
})

test('Compose 项目优先显示，按名称精确分组，可筛选成员、查看日志并逐个操作容器', async ({ page }) => {
  const { open, writes } = await setup(page)
  await open()
  await expect(page.getByRole('group', { name: '共享资源类型' }).getByRole('button').first()).toHaveAccessibleName('Compose 项目')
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
  await expect(page.getByRole('dialog').locator('pre')).toHaveText('logs for shop-web-1\n<main>ok</main>')
  await page.keyboard.press('Escape')
  for (const action of ['重启', '停止', '启动', '停止']) {
    await row.getByRole('button', { name: action }).click()
    await confirm(page, `${action}容器`)
  }
  await row.getByRole('button', { name: /删除容器/ }).click()
  await confirm(page, '删除容器')
  await expect(row).toHaveCount(0)
  expect(writes).toEqual(['logs', 'containerRestart', 'containerStop', 'containerStart', 'containerStop', 'containerDelete']
    .map(action => ({ action, id: 'shop-web-1', confirmed: true })))
})

test('窄屏深色可搜索并确认删除镜像、卷和自定义网络，内置网络不可删除', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const { open, status, writes } = await setup(page)
  status.containers[0].image = 'registry.example.com/' + 'a'.repeat(120)
  await open()
  await expect(page.getByRole('table', { name: 'Compose 项目' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('main select')).toHaveCount(0)
  await switchTo(page, '容器')
  await expect(page.getByText(status.containers[0].image)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  for (const [tab, query, name] of [['镜像', 'latest', 'web:v2'], ['存储卷', 'data', 'shop-data'], ['网络', 'shop_', 'shop_default']]) {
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
    { action: 'networkDelete', id: 'shop_default', confirmed: true },
  ])
})

test('状态请求失败可重试，写入期间锁定弹窗，失败后仅手动重试', async ({ page }) => {
  const { open, status, writes } = await setup(page)
  status.containers = status.containers.filter(item => !item.project)
  await page.route('**/api/docker', route => route.fulfill({ status: 503, json: { error: '无法读取 API 状态' } }), { times: 1 })
  await open()
  await expect(page.getByRole('alert')).toContainText('无法读取 API 状态')
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.getByRole('heading', { name: /暂无\s*Compose 项目/ })).toBeVisible()
  await page.getByRole('button', { name: '查看全部容器' }).click()
  await expect(page.getByRole('table', { name: '容器' })).toContainText('native-web')
  await page.getByRole('button', { name: '断开 Docker API' }).click()
  const gate = Promise.withResolvers<void>()
  await page.route('**/api/docker', async route => {
    await gate.promise
    await route.fulfill({ status: 409, json: { error: '连接忙' } })
  }, { times: 1 })
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '确认断开 Docker API' }).click()
  await expect(dialog.getByRole('button', { name: '正在执行…' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  gate.resolve()
  await expect(dialog.getByRole('alert')).toContainText('连接忙')
  expect(writes).toEqual([])
  await dialog.getByRole('button', { name: '重试' }).click()
  await expect(page.getByRole('button', { name: '连接 Docker API', exact: true })).toBeVisible()
  expect(writes).toEqual([{ action: 'stop', confirmed: true }])
})
