import assert from 'node:assert/strict';

// Folders in the documents drawer: create, move by menu and by drag, nest, collapse,
// rename, reload, and remove a folder while keeping what it held. Canvases move the same way.
// Set LIBRARY_SCREENSHOTS to a folder to save the design states.
export async function verifyFolders(page,canvases) {
  const sketch={id:crypto.randomUUID(),title:'Street sketch',created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',
    revision:1,ai_edited_by:'Claude',ai_edited_at:'2026-01-02T00:00:00Z',seen_at:null,folder_id:null};
  canvases.set(sketch.id,sketch);
  const drawer=page.getByRole('navigation',{name:'My pages'});
  const tab=page.getByRole('button',{name:'My Pages'});
  const row=title=>drawer.locator('.wc-doc-row').filter({hasText:title});
  const folder=name=>drawer.locator('.wc-folder-row').filter({hasText:name});
  const menu=page.getByRole('menu');
  const shots=process.env.LIBRARY_SCREENSHOTS;
  const depth=locator=>locator.evaluate(node=>getComputedStyle(node).getPropertyValue('--wc-depth').trim() || '0');
  // Waits until the row titled title sits at level.
  const atDepth=async (title,level)=>{await showDrawer();await page.waitForFunction(([title,level])=>[...document.querySelectorAll('.wc-drawer .wc-doc-row')].some(node=>
    node.textContent.includes(title) && (getComputedStyle(node).getPropertyValue('--wc-depth').trim() || '0')===level),[title,level]);};
  async function showDrawer() {
    await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    if (await drawer.count()) return drawer.hover({position:{x:140,y:4}});
    await tab.hover();
    await drawer.waitFor();
  }
  await page.reload();
  await showDrawer();

  // The footer's folder button adds a name field at the top of the list.
  await drawer.getByRole('button',{name:'New folder'}).click();
  await drawer.getByLabel('New folder name').fill('Research');
  await drawer.getByLabel('New folder name').press('Enter');
  await folder('Research').waitFor();
  await drawer.getByText('No pages yet. Drag pages here.').waitFor();

  // A canvas moves into a folder from its menu too. The closed folder shows its unseen AI edit.
  await row('Street sketch').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Move to…'}).click();
  await menu.getByRole('menuitem',{name:'Research'}).click();
  await atDepth('Street sketch','1');
  assert.equal(canvases.get(sketch.id).folder_id!==null,true);
  await folder('Research').getByRole('button',{name:'Research',exact:true}).click();
  await row('Street sketch').waitFor({state:'detached'});
  await folder('Research').locator('.wc-status-reply').waitFor();
  await folder('Research').getByRole('button',{name:'Research',exact:true}).click();
  // Drag it back to the top level.
  await row('Street sketch').dragTo(drawer.locator('.wc-tree'),{targetPosition:{x:120,y:(await drawer.locator('.wc-tree').boundingBox()).height-20}});
  await atDepth('Street sketch','0');
  assert.equal(canvases.get(sketch.id).folder_id,null);
  canvases.delete(sketch.id);
  await page.reload();
  await showDrawer();
  await folder('Research').waitFor();

  // Move to… from a document's menu.
  await row('Notebook').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Move to…'}).click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['Top level','Research','New folder']);
  assert.equal(await menu.getByRole('menuitem',{name:'Top level'}).isDisabled(),true);
  await menu.getByRole('menuitem',{name:'Research'}).click();
  await menu.waitFor({state:'detached'});
  await atDepth('Notebook','1');

  // Drag a document onto the folder with step-by-step mouse moves: the folder lights up while hovered.
  await showDrawer();
  const from=await row('Appendix').boundingBox(),to=await folder('Research').boundingBox();
  await page.mouse.move(from.x+60,from.y+from.height/2);
  await page.mouse.down();
  for (let step=1; step<=8; step++) {
    await page.mouse.move(from.x+60,from.y+from.height/2+(to.y-from.y)*step/8);
    await page.waitForTimeout(30);
  }
  await folder('Research').and(drawer.locator('[data-drop]')).waitFor();
  if (shots) await page.screenshot({path:shots+'/folders-dragging.png'});
  await page.mouse.up();
  await atDepth('Appendix','1');
  assert.equal(await drawer.count(),1,'the drawer stays open after a drop');

  // A folder inside a folder, from the folder's menu.
  await showDrawer();
  await folder('Research').click({button:'right'});
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
    ['New folder inside','Rename','Move to…','Remove folderWhat it holds moves up a level']);
  await menu.getByRole('menuitem',{name:'New folder inside'}).click();
  await drawer.getByLabel('New folder name').fill('Papers');
  await drawer.getByLabel('New folder name').press('Enter');
  await folder('Papers').waitFor();
  await showDrawer();
  assert.equal(await depth(folder('Papers')),'1');
  await row('Appendix').dragTo(folder('Papers'));
  await atDepth('Appendix','2');
  if (shots) await page.screenshot({path:shots+'/folders-open.png'});

  await showDrawer();
  // A folder cannot move into a folder inside it.
  await folder('Research').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Move to…'}).click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['Top level','New folder']);
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'detached'});
  // A document's list marks where it is now, with nested folders indented.
  await showDrawer();
  await row('Notebook').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Move to…'}).click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['Top level','Research','Papers','New folder']);
  assert.equal(await menu.getByRole('menuitem',{name:'Research'}).isDisabled(),true);
  if (shots) await page.screenshot({path:shots+'/folders-move.png'});
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'detached'});

  await showDrawer();
  // Collapsing hides what is inside. The open state survives a reload.
  await folder('Papers').getByRole('button',{name:'Papers',exact:true}).click();
  await row('Appendix').waitFor({state:'detached'});
  assert.equal(await folder('Papers').getByRole('button',{name:'Papers',exact:true}).getAttribute('aria-expanded'),'false');

  // Rename a folder.
  await showDrawer();
  await folder('Research').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Rename'}).click();
  await drawer.getByLabel('Folder name').fill('Reading list');
  await drawer.getByLabel('Folder name').press('Enter');
  await folder('Reading list').waitFor();

  await page.reload();
  await showDrawer();
  await folder('Reading list').waitFor();
  assert.equal(await depth(row('Notebook')),'1');
  assert.equal(await row('Appendix').count(),0,'Papers stays closed');
  if (shots) await page.screenshot({path:shots+'/folders-collapsed.png'});

  // Drag a document back to the top level by dropping on the empty part of the list.
  await row('Notebook').dragTo(drawer.locator('.wc-tree'),{targetPosition:{x:120,y:(await drawer.locator('.wc-tree').boundingBox()).height-20}});
  await atDepth('Notebook','0');

  await showDrawer();
  // Removing a folder moves what it held up a level.
  await folder('Reading list').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Remove folder'}).click();
  await folder('Reading list').waitFor({state:'detached'});
  await showDrawer();
  assert.equal(await depth(folder('Papers')),'0');
  await folder('Papers').click({button:'right'});
  await menu.getByRole('menuitem',{name:'Remove folder'}).click();
  await showDrawer();
  await atDepth('Appendix','0');
  await page.reload();
  await showDrawer();
  await row('Appendix').waitFor();
  assert.equal(await drawer.locator('.wc-folder-row').count(),0);
}
