import { expect, test, type Page } from '@playwright/test'

const token = 'a'.repeat(64)
interface Settings {
  domains: { name: string; managed: boolean }[]
  activeDomain: string | null
  defaultDomain: string | null
}

async function openNetworks(page: Page, settings?: Settings, cancel = false) {
  const writes: unknown[] = []
  const responses: Record<string, unknown> = {
    overview: { status: 'running', host: { architecture: 'amd64', cpus: 8, operatingSystem: 'Version 15.7.4' } },
    containers: [], images: [], volumes: [], disk: {}, stats: [], builders: [], machines: [], clusters: [],
    'dns/settings': settings ?? {}, dns: ['legacy.test'],
  }
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/'.length)
    if (request.headers().authorization !== `Bearer ${token}`) return route.fulfill({ status: 401, json: { error: '未授权' } })
    if (request.method() === 'GET') return route.fulfill({ json: responses[path] ?? {} })
    const body = request.postDataJSON()
    writes.push({ path, body })
    if (path !== 'dns/action' || !settings) return route.fulfill({ status: 400, json: { error: '操作无效' } })
    if (cancel) return route.fulfill({ status: 400, json: { error: '已取消管理员授权。' } })
    if (body.action === 'create') settings.domains.push({ name: body.domain, managed: true })
    if (body.action === 'delete') settings.domains = settings.domains.filter(row => row.name !== body.domain)
    if (body.action === 'setDefault') settings.defaultDomain = body.domain
    if (body.action === 'clearDefault') settings.defaultDomain = null
    return route.fulfill({ json: { ok: true } })
  })
  await page.goto(`/#${token}`)
  await page.getByRole('heading', { name: '运行概览' }).waitFor()
  const nav = page.getByRole('navigation', { name: '主导航' })
  if (!await nav.isVisible()) await page.getByRole('button', { name: '切换导航' }).click()
  await nav.getByRole('button', { name: '网络', exact: true }).click()
  return writes
}

test('添加和删除仅在确认后提交，特殊域只读，窄屏不溢出', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const writes = await openNetworks(page, {
    domains: [{ name: 'corp.local', managed: false }], activeDomain: null, defaultDomain: null,
  })
  await expect(page.getByText('http://web.test:8080', { exact: true })).toBeVisible()
  await expect(page.getByText('只读', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '删除域名 corp.local' })).toHaveCount(0)
  await page.getByRole('button', { name: '添加域名' }).click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('textbox', { name: '域名' })
  await expect(input).toHaveValue('test')
  await expect(dialog).toContainText('管理员授权')
  await expect(dialog.locator('input')).toHaveCount(2)
  const checkbox = dialog.getByRole('checkbox')
  const submit = dialog.getByRole('button', { name: '确认并授权' })
  await expect(submit).toBeDisabled()
  await checkbox.check()
  await input.fill('dev.local')
  await expect(checkbox).not.toBeChecked()
  await expect(checkbox).toBeDisabled()
  await expect(submit).toBeDisabled()
  await input.fill('dev.test')
  await checkbox.check()
  expect(writes).toHaveLength(0)
  await submit.click()
  const remove = page.getByRole('button', { name: '删除域名 dev.test' })
  await expect(remove).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await remove.click()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(writes).toHaveLength(1)
  await remove.click()
  await expect(submit).toBeDisabled()
  await checkbox.check()
  await submit.click()
  await expect(dialog).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  expect(writes).toEqual(['create', 'delete'].map(action => ({ path: 'dns/action', body: { action, domain: 'dev.test', confirmed: true } })))
})

test('保存和清除默认域时区分生效值，不自动重启服务', async ({ page }) => {
  const writes = await openNetworks(page, {
    domains: [{ name: 'test', managed: true }, { name: 'old.test', managed: true }],
    defaultDomain: 'old.test', activeDomain: 'old.test',
  })
  await page.getByRole('button', { name: '设为默认' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('已有容器不会自动改名')
  await expect(dialog).not.toContainText('管理员授权')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认保存' }).click()
  await expect(page.getByRole('status').filter({ hasText: '重启容器服务' })).toBeVisible()
  const list = page.getByRole('list', { name: '本地 DNS 域名' })
  await expect(list.getByRole('listitem').filter({ hasText: 'old.test' })).toContainText('当前生效')
  await expect(page.getByRole('button', { name: '删除域名 test' })).toHaveCount(0)
  await page.getByRole('button', { name: '清除默认域' }).click()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认保存' }).click()
  await expect(page.getByRole('button', { name: '删除域名 test' })).toBeVisible()
  await expect(page.getByRole('button', { name: '删除域名 old.test' })).toHaveCount(0)
  expect(writes).toEqual([
    { path: 'dns/action', body: { action: 'setDefault', domain: 'test', previous: 'old.test', confirmed: true } },
    { path: 'dns/action', body: { action: 'clearDefault', domain: 'test', confirmed: true } },
  ])
})

test('取消授权后可见错误，重试必须重新确认', async ({ page }) => {
  const writes = await openNetworks(page, { domains: [], activeDomain: null, defaultDomain: null }, true)
  await expect(page.getByText('尚未配置本地域名')).toBeVisible()
  await page.getByRole('button', { name: '添加域名' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认并授权' }).click()
  await expect(dialog.getByRole('alert')).toContainText('已取消管理员授权')
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await expect(dialog.getByRole('button', { name: '确认并授权' })).toBeDisabled()
  expect(writes).toHaveLength(1)
})

test('虚拟机专用域只添加解析，不改默认域或重启服务', async ({ page }) => {
  const writes = await openNetworks(page, { domains: [], activeDomain: null, defaultDomain: null })
  await page.getByRole('button', { name: '启用虚拟机域名' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('*.machine')
  await expect(dialog.getByRole('textbox')).toHaveCount(0)
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: '确认并授权' }).click()
  await expect(page.getByRole('button', { name: '删除域名 machine' })).toBeVisible()
  await expect(page.getByRole('button', { name: '设为默认' })).toHaveCount(0)
  expect(writes).toEqual([{ path: 'dns/action', body: { action: 'create', domain: 'machine', confirmed: true } }])
})

test('旧版控制台仍能显示域名列表', async ({ page }) => {
  const writes = await openNetworks(page)
  await expect(page.getByText('legacy.test')).toBeVisible()
  await expect(page.getByRole('button', { name: '添加域名' })).toBeDisabled()
  expect(writes).toHaveLength(0)
})
