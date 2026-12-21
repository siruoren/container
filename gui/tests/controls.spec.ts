import { expect, test, type Page } from '@playwright/test'

async function open(page: Page, overrides: Record<string, unknown> = {}) {
  const fixture: Record<string, unknown> = {
    overview: { status: 'running', host: { architecture: 'amd64' } },
    images: [], volumes: [], stats: [], containers: [], machines: [], disk: {},
    operations: { result: { items: [] } }, ...overrides,
  }
  const writes: { path: string; body: unknown }[] = []
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/'.length)
    if (request.method() === 'POST') writes.push({ path, body: request.postDataJSON() })
    return route.fulfill({ json: fixture[path] ?? {} })
  })
  await page.goto(`/#${'0'.repeat(64)}`)
  await expect(page.getByRole('heading', { name: '运行概览' })).toBeVisible()
  return writes
}

async function run(page: Page) {
  await page.getByRole('button', { name: '新建容器' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: '镜像' }).fill('alpine')
  return dialog
}

test('确认框保留键盘和禁用语义，高对比度模式切回系统指示器', async ({ page }) => {
  await open(page, {
    containers: [{ id: 'guest', state: 'running' }],
    usb: { ready: true, devices: [{ id: 'camera', name: 'Camera', vendorId: '1234', productId: '5678' }] },
  })
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '设备与虚拟化' }).click()
  await page.getByRole('button', { name: '接入', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const check = dialog.getByRole('checkbox')
  await expect(check).toBeDisabled()
  await dialog.getByRole('combobox', { name: '目标容器' }).click()
  await dialog.getByRole('option', { name: 'guest' }).click()
  await expect(check).toBeEnabled()
  await expect(check).toHaveCSS('appearance', 'none')
  await check.press('Space')
  await expect(check).toBeChecked()
  await page.emulateMedia({ forcedColors: 'active' })
  await expect(check).toHaveCSS('appearance', 'auto')
  await expect(check).toBeChecked()
})

test('键盘操作保留焦点，Esc 取消，空字符串和布尔值按原类型提交', async ({ page }) => {
  const writes = await open(page)
  const dialog = await run(page)
  await dialog.getByRole('button', { name: '添加端口' }).click()
  const scope = dialog.getByRole('combobox', { name: '访问范围' })
  await expect(scope).toBeFocused()
  await scope.press('Space')
  const list = dialog.getByRole('listbox', { name: '访问范围' })
  await expect(list).toBeVisible()
  await expect(scope).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!)
  await scope.press('ArrowDown')
  const second = list.getByRole('option', { name: '所有接口' })
  await expect(scope).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id'))!)
  await scope.press('Escape')
  await expect(list).toBeHidden()
  await expect(scope).toBeFocused()
  await expect(scope).toHaveText('仅本机')
  await scope.press('End')
  await scope.press('Enter')
  await expect(scope).toHaveText('指定地址')
  await scope.press('ArrowUp')
  await scope.press('Tab')
  await expect(list).toBeHidden()
  await expect(dialog.getByLabel('主机端口')).toBeFocused()
  await dialog.getByLabel('主机端口').fill('3000')
  await dialog.getByLabel('容器端口').fill('80')
  await dialog.getByLabel('主机地址').fill('127.0.0.2')
  const protocol = dialog.getByRole('combobox', { name: '协议' })
  await protocol.press('u')
  await protocol.press('Enter')
  await dialog.getByText('环境变量', { exact: true }).click()
  await dialog.getByRole('button', { name: '添加环境变量' }).click()
  await dialog.getByLabel('变量名').fill('MODE')
  const source = dialog.getByRole('combobox', { name: '变量来源' })
  await source.press('End')
  await source.press('Enter')
  await expect(dialog.getByLabel('变量值')).toHaveCount(0)
  await source.press('Home')
  await source.press('Enter')
  await dialog.getByLabel('变量值').fill('test')
  await dialog.getByRole('button', { name: '创建并运行' }).click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toMatchObject([{ path: 'containers/run', body: { publish: ['127.0.0.2:3000:80/udp'], env: ['MODE=test'] } }])
})

test('没有可用卷时禁用已有卷，跳过禁用项，点按外部收起', async ({ page }) => {
  await open(page)
  const dialog = await run(page)
  await dialog.getByText('存储挂载', { exact: true }).click()
  await dialog.getByRole('button', { name: '添加挂载' }).click()
  const type = dialog.getByRole('combobox', { name: '挂载类型' })
  await type.click()
  const list = dialog.getByRole('listbox', { name: '挂载类型' })
  await expect(list.getByRole('option', { name: '已有卷' })).toBeDisabled()
  await type.press('Home')
  await type.press('Enter')
  await expect(type).toHaveText('输入卷名')
  await type.click()
  await dialog.getByRole('heading').click()
  await expect(list).toBeHidden()
  await expect(type).toHaveText('输入卷名')
})

test('弹层优先向下展开，随视口缩小和对话框滚动翻转并保持对齐', async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 550 })
  await open(page)
  const dialog = await run(page)
  const add = dialog.getByRole('button', { name: '添加端口' })
  for (let i = 0; i < 6; i++) await add.click()
  const field = dialog.getByRole('combobox', { name: '访问范围' }).nth(2)
  const list = dialog.getByRole('listbox', { name: '访问范围' })
  const moveField = (y: number) => field.evaluate((node, y) => {
    node.closest('.gui-modal-body')!.scrollBy(0, node.getBoundingClientRect().top - y)
  }, y)
  const placement = () => field.evaluate(node => {
    const rect = node.getBoundingClientRect()
    const popup = document.getElementById(node.getAttribute('aria-controls')!)?.getBoundingClientRect()
    if (!popup || popup.top < 7 || popup.bottom > window.innerHeight - 7) return 'outside'
    if (Math.abs(popup.top - rect.bottom - 5) < 1) return 'below'
    if (Math.abs(rect.top - popup.bottom - 5) < 1) return 'above'
    return 'detached'
  })
  await moveField(340)
  await field.click()
  await expect(list).toBeVisible()
  await expect.poll(placement).toBe('below')
  await page.setViewportSize({ width: 920, height: 490 })
  await expect.poll(placement).toBe('above')
  await moveField(130)
  await expect.poll(placement).toBe('below')
  await moveField(-50)
  await expect(list).toBeHidden()
})

test.describe('窄屏触摸操作', () => {
  test.use({ viewport: { width: 360, height: 560 }, colorScheme: 'dark', hasTouch: true })
  test('挂载校验聚焦，长列表和长名称限制在视口内，可滚动并点选', async ({ page }) => {
    const last = 'volume-' + 'long'.repeat(30)
    const volumes = [...Array.from({ length: 40 }, (_, i) => ({ name: `data-${i}` })), { name: last }]
    await open(page, { volumes })
    const dialog = await run(page)
    await dialog.getByText('存储挂载', { exact: true }).tap()
    await dialog.getByRole('button', { name: '添加挂载' }).tap()
    const volume = dialog.getByRole('combobox', { name: '存储卷' })
    await dialog.getByRole('button', { name: '创建并运行' }).tap()
    await expect(dialog.getByRole('alert')).toHaveText('请选择存储卷')
    await expect(volume).toBeFocused()
    await volume.tap()
    const list = dialog.getByRole('listbox', { name: '存储卷' })
    await expect(list).toBeVisible()
    await expect(dialog.getByRole('alert')).toHaveText('请选择存储卷')
    const box = (await list.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(360)
    expect(box.y + box.height).toBeLessThanOrEqual(560)
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true)
    await volume.press('End')
    const option = list.getByRole('option', { name: last })
    await expect(option).toBeInViewport()
    await option.tap()
    await expect(volume).toHaveText(last)
    await expect(volume).toBeFocused()
    await expect(list).toBeHidden()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})

test('集群切换后只查询一次新目标，重选当前项不触发请求', async ({ page }) => {
  const writes = await open(page, { clusters: [{ name: 'local', state: 'running' }, { name: 'dev' }] })
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: 'Pods' }).click()
  const cluster = page.getByRole('combobox', { name: '集群' })
  await expect(cluster).toHaveText('local')
  await cluster.click()
  await page.getByRole('option', { name: 'local' }).click()
  await cluster.click()
  await page.getByRole('option', { name: 'dev' }).click()
  await expect.poll(() => writes).toMatchObject([
    { path: 'operations', body: { values: { cluster: 'local' } } },
    { path: 'operations', body: { values: { cluster: 'dev' } } },
  ])
})

test('本地镜像候选离开时收起，高对比度下保留焦点框，点击其他表单操作不丢失', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' })
  await open(page, { images: [{ name: 'alpine:3.20' }] })
  const dialog = await run(page)
  const input = dialog.getByRole('combobox', { name: '镜像' })
  const list = dialog.getByRole('listbox', { name: '本地镜像' })
  await input.press('ArrowDown')
  await expect(input).toHaveCSS('outline-style', 'solid')
  await expect(list.getByRole('option')).toHaveCSS('outline-style', 'solid')
  await input.press('Tab')
  await page.keyboard.press('Tab')
  await expect(list).toBeHidden()
  await input.click()
  await expect(list).toBeVisible()
  await dialog.getByRole('button', { name: '添加端口' }).click()
  await expect(dialog.getByRole('combobox', { name: '访问范围' })).toBeFocused()
  await expect(list).toBeHidden()
})

test('虚拟机自定义镜像可搜索本地候选或填写长引用', async ({ page }) => {
  await open(page, { images: [{ name: 'repo/alpine:latest' }, { name: 'repo/debian:12' }] })
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: 'Linux 虚拟机' }).click()
  await page.getByRole('button', { name: '新建虚拟机' }).click()
  const dialog = page.getByRole('dialog')
  const ubuntu = dialog.getByRole('button', { name: /Ubuntu/ })
  await ubuntu.click()
  const mirror = dialog.getByRole('combobox', { name: '软件源' })
  await mirror.pressSequentially('ustc')
  await mirror.press('Enter')
  await expect(mirror).toHaveAttribute('data-value', 'ustc')
  await dialog.getByRole('button', { name: '使用自定义 rootfs' }).click()
  await dialog.getByRole('button', { name: '返回预设系统' }).click()
  await expect(ubuntu).toHaveAttribute('aria-pressed', 'true')
  await expect(mirror).toHaveAttribute('data-value', 'ustc')
  await dialog.getByRole('button', { name: '使用自定义 rootfs' }).click()
  const image = dialog.getByRole('combobox', { name: 'OCI 系统镜像' })
  await image.fill('deb')
  await expect(dialog.getByRole('option')).toHaveCount(1)
  await image.press('ArrowDown')
  await image.press('Enter')
  await expect(image).toHaveValue('repo/debian:12')
  await image.fill(`repo/${'a'.repeat(150)}:latest`)
  await expect(dialog.getByRole('button', { name: '创建并启动' })).toBeEnabled()
  await expect(dialog.locator('select, datalist')).toHaveCount(0)
})
