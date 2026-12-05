import assert from 'node:assert/strict';

// Importing a link switches to it at once. A placeholder shows while the server fetches it, the
// import keeps going if another page is opened meanwhile (and is saved in the background), and a
// failed import says so in place with a way to try again. Opening a saved page shows a placeholder
// instead of the previous page while it loads.
// fixture: {sourceUrl, sourceId, holdImport()→{release(),fail(message)}, holdRow(id)→{release()}, addEntry(title)→id, removeEntry(id)}.
// Set LIBRARY_SCREENSHOTS to a folder to save the states.
export async function verifyImportSwitch(page,fixture) {
  const drawer=page.getByRole('navigation',{name:'My pages'});
  const tab=page.getByRole('button',{name:'My Pages'});
  const row=title=>drawer.locator('.wc-doc-row').filter({hasText:title});
  const opened=name=>page.getByRole('main',{name,exact:true});
  const importing=page.locator('.app-loading .wc-placeholder-importing');
  const frames=page.locator('main iframe[title="Saved article layout"]');
  const shots=process.env.LIBRARY_SCREENSHOTS;
  const host=new URL(fixture.sourceUrl).hostname;
  async function showDrawer() {
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    if (await drawer.count()) return drawer.hover({position:{x:140,y:4}});
    await tab.hover();
    await drawer.waitFor();
  }
  async function hideDrawer() {
    await page.mouse.move(900,500);
    await drawer.waitFor({state:'detached'});
  }
  const current=async ()=>(await drawer.locator('.wc-doc-open[aria-current="page"] .wc-doc-title').allTextContents()).join('|');

  // Start from another saved page, with the link not yet in the library.
  const notebook=fixture.addEntry('Notebook');
  fixture.removeEntry(fixture.sourceId);
  await page.goto(new URL(page.url()).origin+'/library?document='+notebook);
  await opened('Notebook').waitFor();
  await frames.waitFor();

  // The import switches the main area to a placeholder straight away, and its row is the current one.
  let gate=fixture.holdImport();
  await showDrawer();
  await drawer.getByRole('button',{name:'Import a link'}).click();
  await drawer.getByLabel('Link to import').fill(fixture.sourceUrl);
  await drawer.getByLabel('Link to import').press('Enter');
  await importing.waitFor();
  assert.match(await importing.textContent(),new RegExp('Importing'+host.replace(/\./g,'\\.')));
  assert.equal(await frames.count(),0,'the previous page is no longer shown');
  assert.equal(await page.locator('.app-actions').count(),0,'no Share bar while nothing is saved');
  assert.equal(new URL(page.url()).search,'');
  await showDrawer();
  assert.equal(await current(),host);
  assert.equal(await row(host).locator('.wc-status-saving').count(),1);
  if (shots) await page.screenshot({path:shots+'/import-placeholder-drawer.png'});
  await hideDrawer();
  if (shots) await page.screenshot({path:shots+'/import-placeholder.png'});

  // Another page can be opened meanwhile; the import's row brings the placeholder back.
  await showDrawer();
  await row('Notebook').getByRole('button',{name:'Notebook',exact:true}).click();
  await opened('Notebook').waitFor();
  await frames.waitFor();
  assert.equal(await importing.count(),0);
  await showDrawer();
  assert.equal(await current(),'Notebook');
  await row(host).getByRole('button',{name:host,exact:true}).click();
  await importing.waitFor();
  assert.equal(await current(),host);

  // When the server answers, the page opens there and is saved.
  await Promise.all([page.waitForResponse(res=>res.url().endsWith('/rest/v1/rpc/wc_save_import')),gate.release()]);
  await opened('Field report').waitFor();
  await page.locator('[data-web-comments-layer]').waitFor({state:'attached'});
  await page.waitForFunction(()=>new URL(location.href).searchParams.has('document'));
  await showDrawer();
  assert.equal(await current(),'Field report');
  assert.equal(await drawer.locator('.wc-status-saving').count(),0);
  await hideDrawer();

  // A fresh copy that finishes while another page is open is saved in the background.
  gate=fixture.holdImport();
  await showDrawer();
  await row('Field report').click({button:'right'});
  await page.getByRole('menu').getByRole('menuitem',{name:/^Save a fresh copy/}).click();
  await importing.waitFor();
  assert.match(await importing.textContent(),/ImportingField report/);
  await showDrawer();
  assert.equal(await current(),'Field report');
  await row('Notebook').getByRole('button',{name:'Notebook',exact:true}).click();
  await opened('Notebook').waitFor();
  const saves=page.waitForResponse(res=>res.url().endsWith('/rest/v1/rpc/wc_save_import'));
  gate.release();
  await saves;
  await showDrawer();
  await drawer.locator('.wc-status-saving').waitFor({state:'detached'});
  assert.equal(await current(),'Notebook','the open page stays put');
  assert.equal(await opened('Notebook').count(),1);
  assert.equal(await page.locator('.app-page-background').count(),0,'the background layout is gone once saved');

  // A failed import says so where the page would be, and can be tried again from there.
  gate=fixture.holdImport();
  await row('Field report').click({button:'right'});
  await page.getByRole('menu').getByRole('menuitem',{name:/^Save a fresh copy/}).click();
  await importing.waitFor();
  gate.fail('The page took too long to respond.');
  const failed=page.getByRole('alert').filter({hasText:'Import failed'});
  await failed.waitFor();
  assert.match(await failed.textContent(),/Field report.*The page took too long to respond\./);
  await hideDrawer().catch(()=>{});
  if (shots) await page.screenshot({path:shots+'/import-failed.png'});
  gate=fixture.holdImport();
  await failed.getByRole('button',{name:'Try again'}).click();
  await importing.waitFor();
  await Promise.all([page.waitForResponse(res=>res.url().endsWith('/rest/v1/rpc/wc_save_import')),gate.release()]);
  await opened('Field report').waitFor();

  // Opening a saved page shows a placeholder, not the previous page, until it has loaded.
  const slow=fixture.holdRow(notebook);
  await showDrawer();
  await row('Notebook').getByRole('button',{name:'Notebook',exact:true}).click();
  const opening=page.locator('.app-loading .wc-placeholder-opening');
  await opening.waitFor();
  assert.equal(await opening.textContent(),'Opening Notebook…');
  assert.equal(await frames.count(),0);
  assert.equal(await current(),'Notebook');
  slow.release();
  await opened('Notebook').waitFor();
  await frames.waitFor();

  // Phones get the same placeholder under the top bar.
  if (shots) {
    const size=page.viewportSize();
    await page.setViewportSize({width:390,height:844});
    gate=fixture.holdImport();
    if (!await drawer.count()) await tab.click();
    await row('Field report').click({button:'right'});
    await page.getByRole('menu').getByRole('menuitem',{name:/^Save a fresh copy/}).click();
    await importing.waitFor();
    await page.mouse.click(200,700);
    await drawer.waitFor({state:'detached'}).catch(()=>{});
    await page.screenshot({path:shots+'/import-placeholder-phone.png'});
    await Promise.all([page.waitForResponse(res=>res.url().endsWith('/rest/v1/rpc/wc_save_import')),gate.release()]);
    await page.setViewportSize(size);
  }
}
