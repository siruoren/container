import { expect, test, type Locator, type Page } from '@playwright/test'

async function choose(field: Locator, value: string) {
  await field.click()
  await field.page().locator(`[role="option"][data-value="${value}"]`).click()
}

const containers = [
  { id: 'web-service', state: 'running', image: 'nginx:latest', architecture: 'amd64', cpus: 2, memory: 1073741824, ports: [{ hostPort: 8080, containerPort: 80 }] },
  { id: 'worker', state: 'stopped', image: 'alpine:3.20', architecture: 'amd64' },
]
const responses: Record<string, unknown> = {
  overview: { status: 'running', host: { architecture: 'amd64', cpus: 16, operatingSystem: 'Version 15.7.4' }, paths: { appRoot: '/example/container' } },
  containers,
  images: [{ name: 'nginx:latest', size: 180000000, platforms: ['linux/amd64'] }],
  volumes: [{ name: 'app-data', driver: 'local' }],
  disk: { images: { sizeInBytes: 180000000 }, containers: { sizeInBytes: 68000000 }, volumes: { sizeInBytes: 39000000 } },
  stats: [], builders: [], machines: [], clusters: [], dns: [], operations: { result: [] },
  'containers/web-service/logs': { logs: 'ready\nlistening' },
  'containers/web-service/stats': [],
  'containers/files/list': { path: '/', entries: [{ type: 'directory', name: 'etc', permissions: 'drwxr-xr-x', size: 4096 }] },
}
const token = '0'.repeat(64)
async function open(page: Page, overrides: Record<string, unknown> = {}) {
  const writes: { path: string, body: unknown }[] = []
  const fixture = { ...responses, ...overrides }
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/'.length)
    if (request.headers().authorization !== `Bearer ${token}`) return route.fulfill({ status: 401, json: { error: '未授权' } })
    if (request.method() === 'POST') writes.push({ path, body: request.postDataJSON() })
    return route.fulfill({ json: fixture[path] ?? {} })
  })
  await page.goto(`/#${token}`)
  return writes
}
async function go(page: Page, name: string) {
  const nav = page.getByRole('navigation', { name: '主导航' })
  if (!(await nav.isVisible())) await page.getByRole('button', { name: '切换导航' }).click()
  await nav.getByRole('button', { name, exact: true }).click()
}

test('从概览进入容器、筛选、读取日志和文件，返回列表保留筛选', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /运行中容器/ }).click()
  await page.getByRole('button', { name: '运行中', exact: true }).click()
  await expect(page.getByText('worker', { exact: true })).toHaveCount(0)
  await page.getByText('web-service', { exact: true }).click()
  const facts = page.locator('.cd-facts')
  await expect(facts).toBeVisible()
  expect(await facts.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(2)
  await page.getByRole('tab', { name: '日志' }).click()
  await page.getByLabel('筛选日志').fill('listening')
  await expect(page.getByLabel('日志内容')).toContainText('listening')
  await expect(page.getByLabel('日志内容')).not.toContainText('ready')
  await page.getByRole('tab', { name: '文件' }).click()
  await expect(page.getByText('etc', { exact: true })).toBeVisible()
  await page.getByLabel('返回容器列表').click()
  await expect(page.getByRole('button', { name: '运行中', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('镜像行进入普通创建，端口、环境变量和挂载由结构化控件生成', async ({ page }) => {
  const writes = await open(page)
  await page.getByRole('heading', { name: '运行概览' }).waitFor()
  await page.keyboard.press('Control+k')
  const input = page.getByLabel('搜索页面与资源')
  await input.fill('nginx')
  await input.press('Enter')
  await page.getByRole('button', { name: '运行 nginx:latest' }).click()
  await expect(page.getByPlaceholder('选择本地镜像或输入镜像引用')).toHaveValue('nginx:latest')
  const form = page.getByRole('dialog')
  await expect(form.getByText(/HTTP 示例/)).toHaveCount(0)
  await form.getByText('添加端口', { exact: true }).click()
  await form.getByLabel('主机端口').fill('18080')
  await form.getByLabel('容器端口').fill('80')
  await choose(form.getByLabel('协议', { exact: true }), 'udp')
  await form.getByText('环境变量', { exact: true }).click()
  await form.getByRole('button', { name: '添加环境变量' }).click()
  await form.getByLabel('变量名', { exact: true }).fill('MODE')
  await form.getByLabel('变量值', { exact: true }).fill('a=b')
  await form.getByText('存储挂载', { exact: true }).click()
  await form.getByRole('button', { name: '添加挂载' }).click()
  await choose(form.getByLabel('存储卷', { exact: true }), 'app-data')
  await form.getByLabel('容器路径', { exact: true }).fill('/data')
  await choose(form.getByLabel('访问权限', { exact: true }), 'ro')
  await form.getByRole('button', { name: '创建并运行' }).click()
  await expect(form).toHaveCount(0)
  expect(writes).toMatchObject([{ path: 'containers/run', body: { image: 'nginx:latest', publish: ['127.0.0.1:18080:80/udp'], env: ['MODE=a=b'], volumes: ['app-data:/data:ro'] } }])
})

test('HTTP 示例仅从容器的更多操作进入，限制为本机并显示完成链接', async ({ page }) => {
  const writes = await open(page)
  await expect(page.getByText(/HTTP 示例/)).toHaveCount(0)
  await go(page, '容器')
  await page.getByLabel('容器管理操作').click()
  await page.getByRole('button', { name: '运行 HTTP 示例', exact: true }).click()
  const form = page.getByRole('dialog')
  await expect(form.locator('input')).toHaveCount(1)
  await form.getByLabel('主机端口').fill('8080')
  await expect(form.getByRole('button', { name: '启动示例' })).toBeDisabled()
  await form.getByLabel('主机端口').fill('18444')
  await form.getByRole('button', { name: '启动示例' }).click()
  await expect(form.getByRole('link', { name: '打开网页' })).toHaveAttribute('href', 'http://127.0.0.1:18444/')
  expect(writes).toMatchObject([{ path: 'containers/run', body: { image: 'busybox:1.37.0-musl', publish: ['127.0.0.1:18444:80'], platform: 'linux/amd64', remove: true } }])
})

test('删除要确认，清理操作按目标预填并要求勾选确认', async ({ page }) => {
  const writes = await open(page)
  await go(page, '容器')
  await page.getByLabel('worker 的更多操作').click()
  await expect(page.getByRole('button', { name: '回收空闲空间' })).toBeDisabled()
  await page.getByRole('button', { name: '删除容器', exact: true }).click()
  await page.getByRole('button', { name: '取消' }).click()
  expect(writes).toHaveLength(0)
  await page.getByLabel('web-service 的更多操作').click()
  await page.getByRole('button', { name: '回收空闲空间' }).click()
  const submit = page.getByRole('button', { name: '执行操作' })
  await expect(submit).toBeDisabled()
  await page.getByRole('checkbox').check()
  await submit.click()
  await expect(page.getByText('执行成功', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: 'operations', body: { id: 'clean', values: { id: 'web-service' }, confirmed: true } }])
})

for (const width of [360, 1366]) {
  test(`${width}px 主导航、资源页和主题`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.setViewportSize({ width, height: 800 })
    await open(page)
    await page.getByRole('heading', { name: '运行概览' }).waitFor()
    await page.getByLabel('切换到深色').click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    for (const name of ['概览', '容器', '镜像', '存储卷', '网络', '构建', '集群', 'Pods', '服务', 'Linux 机器', '活动监视', '运行时命令', '设备与虚拟化']) {
      await go(page, name)
      await expect(page.locator('main h1')).toContainText(name)
      await expect(page.locator('main .panel').first()).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width)
    }
    expect(errors).toEqual([])
  })
}

test('服务错误为空时也可见错误并手动重试', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('heading', { name: '运行概览' })).toBeVisible()
  await page.route('**/api/overview', route => route.fulfill({ status: 400, json: { error: '' } }), { times: 1 })
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByText('请求失败（HTTP 400）')).toBeVisible()
  await page.getByRole('button', { name: '重新连接' }).click()
  await expect(page.getByRole('heading', { name: '运行概览' })).toBeVisible()
})

test('macOS 15 限制自定义网络，查询 Pod 固定到选中的集群和命名空间', async ({ page }) => {
  const writes = await open(page, {
    clusters: [{ name: 'cluster-demo', state: 'running', nodes: [] }],
    operations: { result: { items: [{ metadata: { name: 'demo-pod' }, status: { phase: 'Running' } }] } },
  })
  await go(page, '网络')
  await expect(page.getByText(/自定义网络需要 macOS 26/)).toBeVisible()
  await expect(page.getByRole('button', { name: '创建网络' })).toHaveCount(0)
  await go(page, 'Pods')
  await expect(page.getByText('demo-pod')).toBeVisible()
  await page.getByLabel('命名空间').fill('sample')
  await expect(page.getByText('demo-pod')).toHaveCount(0)
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.getByText('demo-pod')).toBeVisible()
  expect(writes.at(-1)?.body).toMatchObject({ id: 'pods', values: { cluster: 'cluster-demo', namespace: 'sample' } })
})

test('服务未注册时显示启动入口，不把资源显示为空列表', async ({ page }) => {
  const writes = await open(page, { overview: { status: 'unregistered' } })
  await expect(page.getByRole('heading', { name: '系统服务未启动' })).toBeVisible()
  await expect(page.getByRole('button', { name: '启动服务', exact: true })).toBeEnabled()
  expect(writes).toHaveLength(0)
})
