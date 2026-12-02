import type { Page } from '@playwright/test';

type SettingsTab = '外观' | '编辑' | '插件' | '更新';

export async function openSettings(page: Page, tab?: SettingsTab) {
  await page.locator('.activity-bar').getByRole('button', { name: '设置', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  if (tab) await dialog.getByRole('tab', { name: tab, exact: true }).click();
  return dialog;
}
