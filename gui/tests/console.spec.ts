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
    if (path === 'machine-creations' && !fixture[path]) {
      const { id, values } = request.postDataJSON()
      return route.fulfill({ json: { id, name: values.id, system: values.system, created: true, status: 'succeeded',
        startedAt: Date.now() - 2000, finishedAt: Date.now(), steps: [], ip: '192.0.2.5' } })
    }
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

test('创建虚拟机只需选择系统，名称避开重复并保留用户修改', async ({ page }) => {
  const machines = [{ id: 'alpine-dev', state: 'running' }]
  const writes = await open(page, { machines })
  await go(page, 'Linux 虚拟机')
  await page.getByRole('button', { name: '新建虚拟机' }).click()
  const form = page.getByRole('dialog')
  await expect(form.getByText(/container machine create|执行操作|ro\/rw/)).toHaveCount(0)
  const name = form.getByLabel('虚拟机名称')
  await expect(name).toHaveValue('alpine-dev-2')
  await form.getByRole('button', { name: /Debian/ }).click()
  await expect(name).toHaveValue('debian-dev')
  await name.fill('alpine-dev')
  await expect(form.getByRole('button', { name: '创建并启动' })).toBeDisabled()
  await name.fill('demo-linux')
  await form.getByRole('button', { name: /Ubuntu/ }).click()
  await expect(name).toHaveValue('demo-linux')
  await form.getByRole('button', { name: '编译构建' }).click()
  await form.getByRole('button', { name: '减少内存' }).click()
  await form.getByRole('button', { name: '只读' }).click()
  machines.push({ id: 'demo-linux', state: 'running' })
  await expect(form.getByText(/外接设备|启用 USB/)).toHaveCount(0)
  await form.getByRole('button', { name: '创建并启动' }).click()
  await expect(form).toContainText('虚拟机已创建并启动')
  await form.getByRole('button', { name: '完成', exact: true }).click()
  await expect(form).toHaveCount(0)
  await expect(page.getByText('demo-linux', { exact: true })).toBeVisible()
  expect(writes).toMatchObject([{ path: 'machine-creations', body: { values: { id: 'demo-linux', system: 'ubuntu', cpus: '4', memory: '7G', homeMount: 'ro' } } }])
})

test('创建进度可以收起并重连，失败时指出阶段和原因，恢复输入且不重复提交', async ({ page }) => {
  await open(page)
  let failed = false
  let submits = 0
  let polls = 0
  const job = { id: '', name: 'dev-staged', system: 'Ubuntu 24.04 LTS', startedAt: Date.now() - 2500 }
  await page.route('**/api/machine-creations**', route => {
    const req = route.request()
    if (req.method() === 'POST') {
      submits++
      job.id = req.postDataJSON().id
    } else {
      expect(req.url()).toContain(job.id)
      if (++polls === 1) return route.abort()
    }
    const status = failed ? 'failed' : 'running'
    return route.fulfill({ json: { ...job, status, steps: [{ id: 'index', label: '验证软件源', detail: '下载软件索引', status, startedAt: job.startedAt }],
      ...(failed ? { error: '镜像站暂时不可用', hint: '选择其他软件源', finishedAt: Date.now() } : {}) } })
  })
  await go(page, 'Linux 虚拟机')
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: '新建虚拟机' }).click()
  await dialog.getByRole('button', { name: /Ubuntu/ }).click()
  await choose(dialog.getByLabel('软件源', { exact: true }), 'ustc')
  await dialog.getByLabel('虚拟机名称').fill(job.name)
  await dialog.getByRole('button', { name: '创建并启动' }).click()
  await expect(dialog).toContainText('下载软件索引')
  await expect(dialog).toContainText('进度更新中断')
  await dialog.getByRole('button', { name: '后台运行' }).click()
  await page.reload()
  await page.getByRole('button', { name: /查看进度/ }).click()
  failed = true
  await expect(dialog.getByRole('alert')).toContainText('镜像站暂时不可用')
  await expect(dialog).toContainText('「验证软件源」失败')
  await dialog.getByRole('button', { name: '返回修改' }).click()
  await expect(dialog.getByLabel('虚拟机名称')).toHaveValue(job.name)
  await expect(dialog.getByLabel('软件源', { exact: true })).toHaveAttribute('data-value', 'ustc')
  expect(submits).toBe(1)
})

function guest() {
  const active = { cpus: 2, memory: 2 ** 31, homeMount: 'none', usb: false }
  return { id: 'dev-linux', state: 'running', platform: 'linux/amd64', home: '/home/dev', username: 'dev',
    containerId: 'dev-linux-abcdef', ...active, active, diskSize: 2 ** 26 }
}

test('按 Mac 地区推荐软件源，选择源后创建，切换到自定义镜像时不改源', async ({ page }) => {
  const writes = await open(page, { overview: { status: 'running', host: { architecture: 'amd64', region: 'CN' } } })
  await go(page, 'Linux 虚拟机')
  await page.getByRole('button', { name: '新建虚拟机' }).click()
  const form = page.getByRole('dialog')
  await form.getByRole('button', { name: /Ubuntu/ }).click()
  const source = form.getByLabel('软件源', { exact: true })
  await expect(source).toHaveAttribute('data-value', 'default')
  await source.click()
  await expect(form.getByRole('option', { name: /CERNET/ })).toContainText('推荐')
  const ustc = form.getByRole('option', { name: /USTC/ })
  await expect(ustc).toContainText('推荐')
  await ustc.click()
  await expect(form).toContainText('mirrors.ustc.edu.cn/ubuntu')
  await form.getByRole('button', { name: '使用自定义 rootfs' }).click()
  await expect(source).toHaveCount(0)
  await form.getByRole('button', { name: /Debian/ }).click()
  await choose(source, 'cernet')
  await expect(form.getByText(/外接设备|启用 USB/)).toHaveCount(0)
  await form.getByRole('button', { name: '创建并启动' }).click()
  await expect(form).toContainText('虚拟机已创建并启动')
  await form.getByRole('button', { name: '完成', exact: true }).click()
  await expect(form).toHaveCount(0)
  expect(writes).toMatchObject([{ path: 'machine-creations', body: { values: { system: 'debian', mirror: 'cernet' } } }])
})

test('源设置、恢复默认与补装 sudo 各自确认，保留待保存的硬件设置', async ({ page }) => {
  const packages = { system: 'ubuntu', mirror: 'default', canRestore: false, sudo: false }
  const vm = { ...guest(), packages }
  const writes = await open(page, { machines: [vm], 'machines/dev-linux/details': vm, 'machines/packages': { ok: true }, usb: { ready: true } })
  await go(page, 'Linux 虚拟机')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('详情').click()
  await page.getByRole('tab', { name: '设置' }).click()
  await button('增加处理器').click()
  const source = page.getByLabel('软件源', { exact: true })
  await choose(source, 'ustc')
  await button('立即应用').click()
  await button('取消').click()
  expect(writes).toHaveLength(0)
  await button('立即应用').click()
  Object.assign(packages, { mirror: 'ustc', canRestore: true })
  await button('确认切换').click()
  await button('恢复默认').click()
  packages.mirror = 'default'
  await button('确认恢复').click()
  await expect(source).toHaveAttribute('data-value', 'default')
  await button('补装 sudo').click()
  await expect(page.getByRole('dialog')).toContainText('免密')
  packages.sudo = true
  await button('确认补装').click()
  await expect(page.getByText('已安装 sudo', { exact: true })).toBeVisible()
  await expect(page.getByLabel('处理器', { exact: true })).toHaveValue('3')
  const target = { id: vm.id, containerId: vm.containerId, confirmed: true }
  expect(writes).toEqual([
    { path: 'machines/packages', body: { ...target, action: 'mirror', mirror: 'ustc' } },
    { path: 'machines/packages', body: { ...target, action: 'mirror', mirror: 'default' } },
    { path: 'machines/packages', body: { ...target, action: 'sudo' } },
  ])
})

test('虚拟机终端分离用户与 Root，取消不连接，切换页签保留会话，离开时断开', async ({ page }) => {
  const vm = guest()
  const opened: string[] = []
  const closed: string[] = []
  await page.routeWebSocket(/\/api\/terminal\//, ws => {
    const path = new URL(ws.url()).pathname
    opened.push(path)
    ws.onClose(() => { closed.push(path) })
    ws.send('ready')
  })
  await open(page, { machines: [vm], 'machines/dev-linux/details': vm, 'machines/dev-linux/logs': { logs: 'guest online' } })
  await go(page, 'Linux 虚拟机')
  await page.getByRole('button', { name: '打开终端' }).click()
  await expect(page.getByRole('heading', { name: '用户终端' }).getByRole('status')).toHaveText('已连接')
  await page.getByRole('tab', { name: '日志' }).click()
  await expect(page.getByText('guest online')).toBeVisible()
  await page.getByRole('button', { name: 'Root 终端' }).click()
  await page.getByRole('button', { name: '取消' }).click()
  expect(opened).toEqual(['/api/terminal/machine/dev-linux/user'])
  await page.getByRole('button', { name: 'Root 终端' }).click()
  await page.getByRole('button', { name: '确认打开 Root 终端' }).click()
  await expect(page.getByRole('heading', { name: 'Root 终端' }).getByRole('status')).toHaveText('已连接')
  await page.getByRole('button', { name: /退出 Root/ }).click()
  await expect(page.getByRole('heading', { name: '用户终端' }).getByRole('status')).toHaveText('已连接')
  expect(opened).toEqual(['/api/terminal/machine/dev-linux/user', '/api/terminal/machine/dev-linux/root'])
  await expect.poll(() => closed).toEqual([opened[1]])
  await page.getByRole('button', { name: '返回虚拟机列表' }).click()
  await expect.poll(() => closed).toEqual([opened[1], opened[0]])
})

test('保存设置保留当前运行值，重启另行确认，关机后只允许启动、设置和删除等离线操作', async ({ page }) => {
  const vm = guest()
  const writes = await open(page, { machines: [vm], 'machines/dev-linux/details': vm, usb: { ready: true, devices: [] } })
  await go(page, 'Linux 虚拟机')
  await page.getByRole('button', { name: vm.id, exact: true }).click()
  const tab = (name: string) => page.getByRole('tab', { name })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await tab('设置').click()
  await button('增加处理器').click()
  await tab('概览').click()
  await button('刷新').click()
  await tab('设置').click()
  await expect(page.getByLabel('处理器', { exact: true })).toHaveValue('3')
  vm.cpus = 3
  await button('保存并重启').click()
  await button('取消').click()
  await expect(page.getByText(/重启后生效.*2 → 3 核/)).toBeVisible()
  await tab('概览').click()
  await expect(page.getByText('2 核', { exact: true })).toBeVisible()
  expect(writes).toEqual([{ path: 'machines/settings', body: { id: vm.id, cpus: 3, memoryMiB: 2048, homeMount: 'none' } }])
  await button('重启').click()
  const old = vm.containerId
  vm.containerId = 'dev-linux-123abc'
  vm.active.cpus = 3
  await button('确认重启虚拟机').click()
  await expect(page.getByText('3 核', { exact: true })).toBeVisible()
  expect(writes[1]).toEqual({ path: 'machines/action', body: { id: vm.id, containerId: old, action: 'restart', confirmed: true } })
  await button('停止').click()
  Object.assign(vm, { state: 'stopped', containerId: undefined, active: undefined })
  await button('确认停止虚拟机').click()
  await expect(button('启动')).toBeVisible()
  for (const name of ['终端', '文件', '监控']) await expect(tab(name)).toBeDisabled()
  await expect(tab('设置')).toBeEnabled()
  await page.getByLabel('管理机器 dev-linux').click()
  await button('删除虚拟机').click()
  await expect(page.getByRole('dialog')).toContainText('无法撤销')
  await button('取消').click()
  await button('启动').click()
  await button('确认启动虚拟机').click()
  await expect.poll(() => writes.at(-1)).toEqual({ path: 'machines/action', body: { id: vm.id, action: 'start', confirmed: true } })
  expect(writes).toHaveLength(4)
})

test('虚拟机 USB 只对已生效的内核开放，固定设备归属并逐次确认', async ({ page }) => {
  const vm = guest()
  const device = { id: 'fixture', name: 'Gamepad', vendorId: '1234', productId: 'abcd', machine: '' }
  const usb = { ready: true, devices: [device, { ...device, id: 'occupied', name: 'Occupied', container: vm.id }] }
  const writes = await open(page, { machines: [vm], 'machines/dev-linux/details': vm, usb })
  await go(page, 'Linux 虚拟机')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('详情').click()
  await page.getByRole('tab', { name: 'USB 设备' }).click()
  await expect(button('接入')).toBeDisabled()
  await expect(button('使用中')).toBeDisabled()
  await button('前往设置').click()
  await expect(page.getByRole('switch')).toHaveCount(0)
  await expect(button('使用内置驱动的内核')).toBeEnabled()
  vm.usb = true
  await button('刷新').click()
  await expect(page.getByText(/重启后生效.*USB.*HID/)).toBeVisible()
  await page.getByRole('tab', { name: 'USB 设备' }).click()
  await expect(button('接入')).toBeDisabled()
  vm.active.usb = true
  await button('刷新').click()
  await button('接入').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('目标虚拟机 dev-linux')
  await expect(dialog.getByRole('combobox')).toHaveCount(0)
  await expect(button('确认接入')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  device.machine = vm.id
  await button('确认接入').click()
  await button('断开').click()
  await expect(button('确认断开')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await button('确认断开').click()
  await expect(dialog).toHaveCount(0)
  const body = { id: device.id, machine: vm.id, confirmed: true }
  expect(writes).toEqual([{ path: 'usb/attach', body }, { path: 'usb/detach', body }])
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
    for (const name of ['概览', '容器', '镜像', '存储卷', '网络', '构建', '集群', 'Pods', '服务', 'Linux 虚拟机', '活动监视', '运行时命令', '设备与虚拟化']) {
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
