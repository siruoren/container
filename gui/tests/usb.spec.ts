import { expect, test, type Page } from '@playwright/test'
import type { ContainerRecord, UsbStatus } from '../src/types'

const device = { id: 'd1', name: 'USB Camera', vendorId: '1234', productId: '5678', location: '0x0010', speed: 5 }
const token = '0'.repeat(64)

async function open(page: Page) {
  const usb: UsbStatus = { ready: true, devices: [{ ...device }] }
  const containers: ContainerRecord[] = [
    { id: 'custom', status: 'running' }, { id: 'off', state: 'stopped', usb: true },
    { id: 'camera', state: 'started', labels: { 'io.container.usb': 'true' } }, { id: 'guest', state: 'running', usb: true },
  ]
  const data: Record<string, unknown> = {
    overview: { status: 'running', host: { architecture: 'amd64' } },
    usb, containers, images: [], volumes: [], stats: [], disk: {}, operations: { result: 'hw.logicalcpu: 8' },
  }
  const writes: Array<{ path: string; body: unknown }> = []
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.slice('/api/'.length)
    if (request.headers().authorization !== `Bearer ${token}`) return route.fulfill({ status: 401, json: { error: '未授权' } })
    if (request.method() === 'POST' && path !== 'operations') {
      const body = request.postDataJSON()
      writes.push({ path, body })
      const selected = usb.devices.find(item => item.id === body.id)
      if (selected && path === 'usb/attach') selected.container = body.container
      if (selected && path === 'usb/detach') delete selected.container
      return route.fulfill({ json: { ok: true } })
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto(`/#${token}`)
  await expect(page.getByRole('heading', { name: '运行概览' })).toBeVisible()
  return { usb, containers, writes }
}

async function devices(page: Page) {
  const nav = page.getByRole('navigation', { name: '主导航' })
  if (!(await nav.isVisible())) await page.getByRole('button', { name: '切换导航' }).click()
  await nav.getByRole('button', { name: '设备与虚拟化' }).click()
}

test('仅对明确确认的设备和容器接入、断开，切换目标须重新确认', async ({ page }) => {
  const { usb, writes } = await open(page)
  usb.devices.push({ ...device, id: 'd2', location: '0x0020' })
  await devices(page)
  const row = page.getByRole('row').filter({ hasText: '0x0020' })
  const dialog = page.getByRole('dialog')
  const target = dialog.getByRole('combobox', { name: '目标容器' })
  const check = dialog.getByRole('checkbox')
  const attach = dialog.getByRole('button', { name: '确认接入' })
  await expect(page.getByRole('table', { name: '外接 USB 设备' })).toBeVisible()
  await expect(row).toContainText('SuperSpeed')
  await row.getByRole('button', { name: '接入' }).click()
  await expect(dialog).toContainText('0x0020')
  await expect(dialog).toContainText('从 Mac 断开')
  await expect(dialog).toContainText('macOS 可能会弹出管理员授权窗口')
  await expect(dialog).toContainText('仅 USB 助手会获得管理员权限')
  await expect(check).toHaveAccessibleName(/Mac 可暂时停用此设备/)
  await expect(target).toHaveAttribute('data-value', 'camera')
  await target.click()
  await expect(dialog.locator('[role="option"]:not([aria-disabled="true"])')).toHaveText(['camera · 已启用 USB', 'guest · 已启用 USB', 'custom'])
  await target.press('Escape')
  await expect(attach).toBeDisabled()
  await check.check()
  await target.click()
  await dialog.getByRole('option', { name: 'custom', exact: true }).click()
  await expect(attach).toBeDisabled()
  await dialog.getByRole('button', { name: '取消' }).click()
  expect(writes).toEqual([])
  await row.getByRole('button', { name: '接入' }).click()
  await target.click()
  await dialog.getByRole('option', { name: 'custom', exact: true }).click()
  await check.check()
  await attach.click()
  await expect(row).toContainText('custom')
  await row.getByRole('button', { name: '断开' }).click()
  await expect(dialog).toContainText('custom')
  await expect(dialog).not.toContainText('管理员授权')
  await expect(target).toHaveCount(0)
  const detach = dialog.getByRole('button', { name: '确认断开' })
  await expect(detach).toBeDisabled()
  await check.check()
  await detach.click()
  await expect(row).toContainText('未接入')
  const body = { id: 'd2', container: 'custom', confirmed: true }
  expect(writes).toEqual([{ path: 'usb/attach', body }, { path: 'usb/detach', body }])
})

test('窄屏可刷新设备，服务未就绪或没有运行中容器时禁用接入', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  const { usb, containers, writes } = await open(page)
  usb.ready = false
  usb.reason = '缺少专用内核'
  await devices(page)
  const refresh = page.getByRole('button', { name: '刷新 USB 设备' })
  const attach = page.getByRole('button', { name: '接入', exact: true })
  await expect(page.getByRole('alert')).toContainText(usb.reason)
  await expect(attach).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  usb.ready = true
  containers.length = 0
  await refresh.click()
  await expect(page.getByText(/没有运行中的容器/)).toBeVisible()
  await expect(attach).toBeDisabled()
  usb.devices.length = 0
  await refresh.click()
  await expect(page.getByText(/未检测到外接 USB 设备/)).toBeVisible()
  expect(writes).toEqual([])
})

test('设备查询失败可重试，专用内核不可用时仍能断开已有会话', async ({ page }) => {
  const { usb, containers, writes } = await open(page)
  usb.ready = false
  usb.devices[0].container = 'guest'
  containers.length = 0
  await page.route('**/api/usb', route => route.fulfill({ status: 400, json: { error: '读取设备失败' } }), { times: 1 })
  await devices(page)
  await expect(page.getByRole('alert')).toContainText('读取设备失败')
  await page.getByRole('button', { name: '重试' }).click()
  await page.getByRole('button', { name: '断开', exact: true }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '确认断开' }).click()
  await expect(page.getByRole('button', { name: '接入', exact: true })).toBeDisabled()
  expect(writes).toEqual([{ path: 'usb/detach', body: { id: 'd1', container: 'guest', confirmed: true } }])
})

test('操作期间锁定确认弹窗，后端拒绝后显示错误且不自动重试', async ({ page }) => {
  await open(page)
  const gate = Promise.withResolvers<void>()
  let calls = 0
  await page.route('**/api/usb/attach', async route => {
    calls++
    await gate.promise
    await route.fulfill({ status: 400, json: { error: '内核不支持 USB' } })
  })
  await devices(page)
  await page.getByRole('button', { name: '接入', exact: true }).click()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: '确认接入' }).click()
  await expect(page.getByRole('button', { name: '正在处理…' })).toBeDisabled()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog', { name: '接入 USB 设备' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeVisible()
  gate.resolve()
  await expect(page.getByRole('alert')).toContainText('内核不支持 USB')
  await expect(page.getByRole('button', { name: '接入', exact: true })).toBeEnabled()
  expect(calls).toBe(1)
})

test('新建容器默认不传 USB，启用时检查就绪状态，启动后不自动接入', async ({ page }) => {
  const { usb, writes } = await open(page)
  const dialog = page.getByRole('dialog')
  const enable = dialog.getByRole('checkbox', { name: '启用 USB 支持' })
  const submit = dialog.getByRole('button', { name: '创建并运行' })
  await page.getByRole('button', { name: '新建容器' }).click()
  await expect(enable).not.toBeChecked()
  await dialog.getByPlaceholder('选择本地镜像或输入镜像引用').fill('alpine')
  await submit.click()
  await expect(dialog).toHaveCount(0)
  expect(writes[0].body).not.toHaveProperty('usb')
  usb.ready = false
  usb.reason = '缺少专用内核'
  await page.getByRole('button', { name: '新建容器' }).click()
  await dialog.getByPlaceholder('选择本地镜像或输入镜像引用').fill('alpine')
  await enable.check()
  await expect(dialog).toContainText('设备与虚拟化')
  await expect(dialog.getByRole('alert')).toContainText(usb.reason)
  await expect(submit).toBeDisabled()
  usb.ready = true
  await dialog.getByRole('button', { name: '重新检查' }).click()
  await submit.click()
  await expect(dialog).toHaveCount(0)
  expect(writes).toMatchObject([{ path: 'containers/run' }, { path: 'containers/run', body: { usb: true } }])
})
