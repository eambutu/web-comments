import assert from 'node:assert/strict';

// The documents drawer: rename, the per-document menu and removal with confirmation,
// by mouse, touch and keyboard.
export async function verifySourceRemoval(page,sourceUrl) {
  const drawer=page.getByRole('navigation',{name:'My pages'});
  const tab=page.getByRole('button',{name:'My Pages'});
  const row=title=>drawer.locator('.wc-doc-row').filter({hasText:title});
  const opened=name=>page.getByRole('main',{name,exact:true});
  const menu=page.getByRole('menu');
  const dialog=page.getByRole('dialog');
  const confirm=dialog.getByRole('button',{name:'Remove',exact:true});
  // Puts the pointer over the drawer, opening it from the tab when needed.
  async function showDrawer() {
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    if (await drawer.count()) return drawer.hover({position:{x:140,y:4}});
    await tab.hover();
    await drawer.waitFor();
  }
  await page.reload();
  await opened('Field report').waitFor();
  const firstAddress=page.url();

  // Idle: only the My Pages button shows. Hover opens the drawer, leaving closes it.
  // Set LIBRARY_SCREENSHOTS to a folder to save both states.
  assert.equal(await drawer.count(),0);
  const shots=process.env.LIBRARY_SCREENSHOTS;
  if (shots) await page.screenshot({path:shots+'/library-idle.png'});
  await showDrawer();
  if (shots) await page.screenshot({path:shots+'/library-drawer.png'});
  assert.equal(await row('Field report').locator('[aria-current="page"]').count(),1);
  // A site's favicon replaces its initial once loaded. Sites without one keep the initial.
  await row('Field report').locator('img.wc-site-icon').waitFor();
  assert.equal(await row('Notebook').locator('img').count(),0);
  await page.mouse.move(900,500);
  await drawer.waitFor({state:'detached'});

  // ⋯ and right-click open the same menu. Esc closes it and the drawer stays open.
  await showDrawer();
  await row('Notebook').hover();
  await row('Notebook').getByRole('button',{name:'More actions for Notebook'}).click();
  await menu.getByText('publication.example · Saved',{exact:false}).waitFor();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
    ['Open live page','Copy share link','Rename','Move to…','Save a fresh copyRe-captures the page and keeps your threads','Remove from library']);
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'detached'});
  await row('Notebook').click({button:'right'});
  await menu.waitFor();

  // Rename keeps the drawer open until the name is saved.
  await menu.getByRole('menuitem',{name:'Rename'}).click();
  const name=drawer.getByLabel('Document name');
  await name.fill('Field notebook');
  await name.press('Enter');
  await row('Field notebook').waitFor();
  await page.reload();
  await opened('Field report').waitFor();
  await showDrawer();
  await row('Field notebook').waitFor();

  await row('Field notebook').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Remove from library'}).click();
  await page.getByRole('dialog',{name:/Remove “Field notebook”/}).waitFor();
  assert.equal(page.url(),firstAddress);
  assert.equal(await dialog.getByRole('button',{name:'Cancel'}).evaluate(node=>node===document.activeElement),true);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});

  // Touch: tap the tab, then long-press a row to open its menu.
  await page.setViewportSize({width:390,height:844});
  await page.mouse.move(370,800);
  await drawer.waitFor({state:'detached'});
  await tab.tap();
  await row('Field notebook').getByRole('button',{name:'Field notebook',exact:true}).tap();
  await opened('Field notebook').waitFor();
  const notebookAddress=page.url();
  assert.notEqual(notebookAddress,firstAddress);
  await showDrawer();
  await row('Field notebook').dispatchEvent('contextmenu');
  await menu.getByRole('menuitem',{name:'Remove from library'}).tap();

  // Fail one delete to exercise retry using the same confirmation.
  const endpoint='**/rest/v1/wc_library?*';
  const failOnce=async route=>{
    if (route.request().method()!=='DELETE') return route.fallback();
    await route.fulfill({status:503,json:{message:'Temporarily unavailable'}});
  };
  await page.route(endpoint,failOnce);
  await confirm.tap();
  await dialog.getByRole('alert').filter({hasText:'Temporarily unavailable'}).waitFor();
  await page.unroute(endpoint,failOnce);
  await confirm.tap();
  await opened('Appendix').waitFor();
  assert.equal(await row('Field notebook').count(),0);
  const lastAddress=page.url();

  // Keyboard: Shift+F10 on a row opens the menu, and Enter confirms.
  await page.setViewportSize({width:1440,height:960});
  await showDrawer();
  await row('Field report').getByRole('button',{name:'Field report',exact:true}).focus();
  await page.keyboard.press('Shift+F10');
  await menu.getByRole('menuitem',{name:'Remove from library'}).press('Enter');
  await confirm.click();
  await row('Field report').waitFor({state:'detached'});
  assert.equal(page.url(),lastAddress);
  await opened('Appendix').waitFor();

  await showDrawer();
  await row('Appendix').hover();
  await row('Appendix').getByRole('button',{name:'More actions for Appendix'}).click();
  await menu.getByRole('menuitem',{name:'Remove from library'}).press('Enter');
  await confirm.press('Enter');
  await page.getByRole('heading',{name:'Import a public article or PDF'}).waitFor();
  assert.equal(new URL(page.url()).search,'');
  await page.reload();
  await page.getByRole('heading',{name:'Import a public article or PDF'}).waitFor();

  // Importing the same link again restores its threads.
  await page.getByRole('button',{name:'Import a link'}).click();
  await page.getByLabel('Link to import').fill(sourceUrl);
  await page.keyboard.press('Enter');
  await opened('Field report').waitFor();
  await page.getByRole('button',{name:/^Open comment 1,/}).waitFor();
}
