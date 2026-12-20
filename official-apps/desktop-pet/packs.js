import { mountScript, scriptURL } from './petScript.js';
import { Unzip, UnzipInflate } from 'fflate';
import { OrbitPetPackManifestSchema, BUILTIN_DEFAULT_PET_PACK_ID } from '../../src/shared/pet.ts';

const MB = 1024 * 1024;
const raster = /\.(png|jpe?g|webp|gif)$/i;
const sandboxAsset = /\.(html|m?js|css|json|svg)$/i;
const isManifest = name => /(^|\/)pet\.json$/.test(name);
const ignoredFile = /(^|\/)(\.DS_Store|Thumbs\.db|(?:README|LICENSE)(?:\.md|\.txt)?)$/i;

function assetKind(name) {
  if (ignoredFile.test(name)) return 'ignore';
  if (raster.test(name)) return 'image';
  if (isManifest(name)) return 'manifest';
  if (sandboxAsset.test(name)) return 'sandbox';
  throw Error('仅支持宠物包和图片文件');
}

function safePath(name) {
  const path = name.replaceAll('\\', '/').replace(/^\.\//, '');
  if (path.split('/').some(part => !part || /[:\0?#%]|[. ]$/.test(part))) throw Error('宠物包路径无效');
  return path;
}

// Only read into memory. No ZIP paths are ever passed to a filesystem or browser URL.
async function unpack(file) {
  if (file.size > 20 * MB) throw Error('ZIP 不能超过 20 MB');
  const files = new Map();
  let total = 0;
  let count = 0;
  let skipped = 0;
  const zip = new Unzip(entry => {
    if (entry.name.endsWith('/')) return;
    const name = safePath(entry.name);
    if (++count > 120 || files.has(name)) throw Error('重复文件或文件超过 120 个');
    const kind = assetKind(name);
    if (kind === 'ignore') {
      skipped++;
      return;
    }
    if (kind === 'sandbox') {
      // Keep only the path for manifest checks. Never inflate HTML, scripts or SVG.
      files.set(name, null);
      return;
    }
    const limit = kind === 'image' ? 3 * MB : MB;
    const chunks = [];
    let size = 0;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      total += chunk.length;
      if (size > limit || total > 40 * MB) throw Error('宠物包解压后过大');
      chunks.push(chunk);
      if (final) {
        if (entry.originalSize !== undefined && size !== entry.originalSize) throw Error('ZIP 文件大小不匹配');
        files.set(name, new Blob(chunks));
      }
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Limit the output of any single inflate step, even for forged size headers.
  for (let i = 0; i < bytes.length; i += 4096) {
    zip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  }
  if (files.size + skipped !== count) throw Error('ZIP 文件不完整');
  return files;
}

async function image(blob) {
  if (!blob || blob.size > 3 * MB) throw Error('图片缺失或超过 3 MB');
  const header = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  let type;
  if (header.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png';
  else if (header.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
  else if (/^GIF8[79]a/.test(header)) type = 'image/gif';
  else if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') type = 'image/webp';
  else throw Error('仅支持 PNG、JPEG、GIF 和 WebP 图片');
  return new Blob([await blob.arrayBuffer()], { type });
}

export async function readPack(files) {
  const first = files[0];
  if (files.length === 1 && raster.test(first.name) && !first.webkitRelativePath) {
    return { id: crypto.randomUUID(), name: first.name.slice(0, 32), states: { idle: await image(first) } };
  }
  let assets;
  if (files.length === 1 && /\.zip$/i.test(first.name) && !first.webkitRelativePath) {
    assets = await unpack(first);
  } else {
    if (files.length > 120) throw Error('文件超过 120 个');
    assets = new Map();
    // The browser includes the selected directory itself in webkitRelativePath.
    const prefix = first?.webkitRelativePath?.match(/^[^/]+\//)?.[0];
    const offset = prefix && Array.from(files).every(file => file.webkitRelativePath?.startsWith(prefix)) ? prefix.length : 0;
    for (const file of files) {
      const path = safePath(file.webkitRelativePath || file.name).slice(offset);
      const kind = assetKind(path);
      if (kind === 'ignore') continue;
      if (assets.has(path)) throw Error('重复文件');
      assets.set(path, kind === 'sandbox' ? null : file);
    }
  }
  const roots = assets.has('pet.json') ? ['pet.json'] : [...assets.keys()].filter(name => /^[^/]+\/pet\.json$/.test(name));
  if (roots.length > 1) throw Error('请选择一个宠物包');
  const [root] = roots;
  if (!root || assets.get(root).size > MB) throw Error('缺少 pet.json 或超过 1 MB');
  const manifest = OrbitPetPackManifestSchema.parse(JSON.parse(await assets.get(root).text()));
  const imageOnly = manifest.type === 'sandbox';
  if (imageOnly && manifest.entry !== undefined) {
    const entry = safePath(manifest.entry);
    if (!/\.html$/i.test(entry) || !assets.has(root.slice(0, -8) + entry)) throw Error('脚本包缺少 HTML 入口');
  }
  if (!imageOnly && (manifest.entry !== undefined || [...assets.values()].includes(null))) {
    throw Error('图片包仅支持 pet.json 和图片文件');
  }
  if (manifest.id === BUILTIN_DEFAULT_PET_PACK_ID) throw Error('不能替换内置精灵');
  const states = {};
  for (const [mood, file] of Object.entries(manifest.states)) {
    if (!raster.test(file)) throw Error('宠物状态必须引用本地图片');
    states[mood] = await image(assets.get(root.slice(0, -8) + safePath(file)));
  }
  return { id: manifest.id, name: manifest.name, dialogues: manifest.dialogues, states, imageOnly };
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('orbit-pet-packs', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('packs');
      request.result.createObjectStore('settings');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

// One transaction keeps the active skin, menu and images consistent across reloads.
function update(db, id, pack, names, removed) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['packs', 'settings'], 'readwrite');
    tx.onabort = () => reject(tx.error);
    tx.oncomplete = resolve;
    if (pack) tx.objectStore('packs').add(pack, id);
    if (removed) tx.objectStore('packs').delete(removed);
    tx.objectStore('settings').put({ id, names: [...names] }, 'menu');
  });
}

function read(db, store, key) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function setupPacks(face, setBuiltin) {
  const stage = document.createElement('span');
  stage.className = 'pet-stage';
  face.replaceWith(stage);
  const img = new Image();
  stage.append(face);
  const manage = document.createElement('button');
  manage.textContent = '皮肤';
  manage.id = 'pet-skins';
  stage.after(manage);
  const dialog = document.createElement('dialog');
  dialog.id = 'pet-packs';
  dialog.setAttribute('aria-label', '宠物皮肤');
  dialog.innerHTML = `
    <form method="dialog"><strong>宠物皮肤</strong><button>完成</button></form>
    <fieldset disabled>
      <select aria-label="当前皮肤"></select>
      <button id="remove">删除</button>
      <button id="pick">导入图片或 ZIP</button>
      <button id="folder">导入文件夹</button>
      <button id="legacy">复制旧版当前皮肤</button>
      <button hidden id="pet-script">本次启用旧版交互脚本</button>
      <input hidden type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.zip">
      <input hidden type="file" webkitdirectory multiple>
    </fieldset>
    <output aria-live="polite">读取中…</output>`;
  document.body.append(dialog);
  const menu = dialog.querySelector('select');
  const remove = dialog.querySelector('#remove');
  const controls = dialog.querySelector('fieldset');
  const status = dialog.querySelector('output');
  let db;
  let names = new Map();
  let current;
  let timer;
  let url;

  const script = dialog.querySelector('#pet-script');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const frame = { pet: {}, mood: 'idle', action: 'none' };
  let granted;
  let dispose;
  let closed = false;

  function revokeScript() {
    if (granted) void window.orbitSDK.pet.disableLegacyScript().catch(() => {
      status.textContent = '请关闭桌宠以结束授权';
    });
    granted = null;
  }

  function syncScript() {
    const enabled = granted && !document.hidden && !motion.matches && !document.body.classList.contains('compact');
    if (!enabled) {
      dispose?.();
      dispose = undefined;
    } else if (!dispose) {
      dispose = mountScript(stage, granted, current.name, () => frame, () => {
        revokeScript();
        syncScript();
        status.textContent = '无法加载交互脚本，已恢复图片';
      });
    }
    img.hidden = Boolean(dispose);
    script.hidden = !current?.legacyScript || !window.orbitSDK?.pet?.enableLegacyScript;
    script.textContent = granted ? '停用旧版交互脚本' : '本次启用旧版交互脚本';
  }

  const observer = new MutationObserver(syncScript);
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  document.addEventListener('visibilitychange', syncScript);
  motion.addEventListener('change', syncScript);
  script.onclick = async () => {
    if (granted) {
      revokeScript();
      syncScript();
      status.textContent = '已恢复图片';
      return;
    }
    if (motion.matches) {
      status.textContent = '减少动态效果已开启，继续使用图片';
      return;
    }
    controls.disabled = true;
    const selected = current;
    try {
      const grant = await window.orbitSDK.pet.enableLegacyScript(selected.id);
      if (closed || current !== selected || !dialog.open) {
        if (grant) await window.orbitSDK.pet.disableLegacyScript();
        return;
      }
      granted = scriptURL(grant, selected.id);
      syncScript();
      status.textContent = granted ? '本次使用旧版交互脚本，重启后恢复图片' : '未启用，继续使用图片';
    } catch {
      status.textContent = '无法启用，请检查旧版当前皮肤是否匹配';
    } finally {
      controls.disabled = false;
    }
  };

  function display(mood, action = 'none') {
    frame.mood = mood;
    frame.action = action;
    URL.revokeObjectURL(url);
    if (current) {
      setBuiltin(false);
      url = URL.createObjectURL(current.states[mood] || current.states.idle);
      img.src = url;
      img.alt = current.name;
    }
    const visual = current ? img : face;
    if (stage.firstChild !== visual) stage.replaceChildren(visual);
    syncScript();
    if (!current) setBuiltin(true);
  }

  function resetMenu() {
    remove.textContent = '删除';
    remove.disabled = !current;
    menu.replaceChildren(new Option('默认精灵', ''), ...Array.from(names, ([id, name]) => new Option(name, id)));
    menu.value = current?.id || '';
  }

  async function change(id, files, deleting = false) {
    controls.disabled = true;
    status.textContent = '正在处理…';
    try {
      const nextNames = new Map(names);
      let next;
      if (files) {
        if (files === 'legacy') {
          next = await window.orbitSDK.pet.readLegacyPet();
          if (names.has(next.id)) {
            status.textContent = '已有同 ID 的皮肤，未覆盖';
            return;
          }
          const states = {};
          for (const [mood, bytes] of Object.entries(next.states)) {
            states[mood] = await image(new Blob([bytes]));
          }
          next = { ...next, states, legacyScript: next.imageOnly === true };
        } else {
          next = await readPack(files);
        }
        id = next.id;
        if (names.has(id)) throw Error('已有同 ID 的皮肤，请先删除旧版');
        for (const asset of Object.values(next.states)) {
          const preview = new Image();
          preview.src = URL.createObjectURL(asset);
          try {
            await preview.decode();
            if (preview.naturalWidth * preview.naturalHeight > 4096 ** 2) throw Error('图片尺寸过大');
          } finally {
            URL.revokeObjectURL(preview.src);
          }
        }
        nextNames.set(id, next.name);
      } else if (deleting) {
        nextNames.delete(current.id);
      } else if (id) {
        next = await read(db, 'packs', id);
      }
      await update(db, id, files && next, nextNames, deleting && current.id);
      names = nextNames;
      revokeScript();
      current = next;
      clearTimeout(timer);
      display('idle');
      status.textContent = deleting ? '已删除' : '已切换皮肤';
      if (current?.imageOnly) status.textContent = '仅使用图片和台词，脚本不会运行';
    } catch (error) {
      status.textContent = error.name === 'Error' ? error.message : '操作失败，请检查图片、pet.json 和可用空间';
    } finally {
      resetMenu();
      controls.disabled = false;
    }
  }

  manage.onclick = () => dialog.showModal();
  dialog.onclose = () => { remove.textContent = '删除'; };
  menu.onchange = () => change(menu.value);
  remove.onclick = () => {
    if (remove.textContent === '确认删除') void change('', null, true);
    else remove.textContent = '确认删除';
  };
  const inputs = dialog.querySelectorAll('input');
  const legacy = dialog.querySelector('#legacy');
  legacy.hidden = !window.orbitSDK?.pet?.readLegacyPet;
  legacy.onclick = () => change('', 'legacy');
  dialog.querySelector('#pick').onclick = () => inputs[0].click();
  dialog.querySelector('#folder').onclick = () => inputs[1].click();
  for (const input of inputs) input.onchange = () => {
    const files = Array.from(input.files);
    input.value = '';
    if (files.length) void change('', files);
  };

  openDatabase().then(async database => {
    db = database;
    const settings = await read(db, 'settings', 'menu');
    if (settings) {
      names = new Map(settings.names);
      if (settings.id) current = await read(db, 'packs', settings.id);
    }
    display('idle');
    resetMenu();
    controls.disabled = false;
    status.textContent = current?.imageOnly ? '仅使用图片和台词，脚本不会运行' : '支持图片和宠物包，脚本包仅导入图片和台词';
  }).catch(() => { status.textContent = '无法读取本地皮肤，请重新打开桌宠'; });

  window.addEventListener('pagehide', () => {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    closed = true;
    observer.disconnect();
    document.removeEventListener('visibilitychange', syncScript);
    motion.removeEventListener('change', syncScript);
    dispose?.();
    db?.close();
  });
  return {
    stage,
    get pack() { return current; },
    get custom() { return Boolean(current); },
    setPhysics(pet) { frame.pet = pet; },
    react(mood, action) {
      if (!current) return;
      clearTimeout(timer);
      display(granted || current.states[mood] ? mood : 'eating', action);
      timer = setTimeout(() => display('idle'), 2400);
    },
  };
}
