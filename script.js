const MANIFEST_URL = 'data/manifest.json';
const STANDS_DIR   = 'Разделы/';
const CLICKS_STORAGE_KEY = 'kiosk_doc_clicks_v1';
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const HOT_CLICKS_THRESHOLD = 10;
const DOUBLE_CLICK_GUARD_MS = 5000;

const IMAGE_EXTS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif',
  'jpg', 'jpeg', 'png', 'webp', 'gif'
]);

let MANIFEST_DATA = null;
let CURRENT_STAND_ID = null;

function buildItemHref(standId, f){
  if (!f) return '';
  if (f.url) return f.url;
  if (f.subfolder){
    return `${STANDS_DIR}${encodeURIComponent(standId)}/${encodeURIComponent(f.subfolder)}/${encodeURIComponent(f.name || '')}`;
  }
  return `${STANDS_DIR}${encodeURIComponent(standId)}/${encodeURIComponent(f.name || '')}`;
}

function isImageFile(f, href = ''){
  const rawExt = String((f && f.ext) || '').toLowerCase();
  if (IMAGE_EXTS.has(rawExt)) return true;
  const cleanPart = String(href || buildItemHref(CURRENT_STAND_ID || '', f) || (f && f.name) || '').split('#')[0];
  return /\.(jpe?g|png|webp|gif)(\?|$)/i.test(cleanPart);
}

function hasPhotoFiles(standId, files){
  if (!Array.isArray(files)) return false;
  return files.some(f => isImageFile(f, buildItemHref(standId, f)));
}

function appendPdfToolbarParam(href){
  if (!href) return href;
  const cleanPart = href.split('#')[0];
  const isPdfUrl = /\.pdf(\?|$)/i.test(cleanPart);
  if (!isPdfUrl) return href;

  const [beforeHash, existingHash = ''] = href.split('#');
  const params = new URLSearchParams(existingHash.replace(/^&/, ''));
  params.set('toolbar', '0');
  return `${beforeHash}#${params.toString()}`;
}

function isScheduleFolder(standId, folder){
  if (folder && folder.isSchedule) return true;
  const idStr = String(standId || '').toLowerCase();
  const titleStr = String((folder && folder.title) || '').toLowerCase();
  return (
    idStr.includes('raspis') ||
    idStr.includes('schedule') ||
    idStr.includes('расписан') ||
    titleStr.includes('расписан') ||
    titleStr.includes('замен')
  );
}

function getScheduleHotTargetDays(now = new Date()){
  const today = now.getDay(); // 0 = вс, 1 = пн, ..., 6 = сб
  const tomorrow = today === 6 ? 1 : (today + 1) % 7;
  return { today, tomorrow };
}

function getManifestClickKey(standId, f){
  if (!f || !f.name) return '';
  return f.subfolder ? `${standId}/${f.subfolder}/${f.name}` : `${standId}/${f.name}`;
}

function loadCleanClicksMap(nowMs = Date.now()){
  const cutoff = nowMs - WINDOW_MS;
  try {
    const raw = JSON.parse(localStorage.getItem(CLICKS_STORAGE_KEY) || '{}');
    if (!raw || typeof raw !== 'object') return {};

    const cleaned = {};
    for (const [key, list] of Object.entries(raw)){
      if (!Array.isArray(list)) continue;
      const valid = list.filter(ts => typeof ts === 'number' && Number.isFinite(ts) && ts >= cutoff);
      if (valid.length > 0){
        cleaned[key] = valid;
      }
    }
    return cleaned;
  } catch (_) {
    return {};
  }
}

function recordDocumentClick(standId, f){
  const key = getManifestClickKey(standId, f);
  if (!key) return;

  const nowMs = Date.now();
  const clicksMap = loadCleanClicksMap(nowMs);
  const current = clicksMap[key] || [];
  const lastTs = current[current.length - 1];

  if (typeof lastTs === 'number' && (nowMs - lastTs) < DOUBLE_CLICK_GUARD_MS){
    return;
  }

  current.push(nowMs);
  clicksMap[key] = current;

  try {
    localStorage.setItem(CLICKS_STORAGE_KEY, JSON.stringify(clicksMap));
  } catch (_) {}
}

function isFileHotWithClicks(standId, f, clicksMap){
  if (f && f.hot) return true;
  const key = getManifestClickKey(standId, f);
  if (!key || !clicksMap || !Array.isArray(clicksMap[key])) return false;
  return clicksMap[key].length >= HOT_CLICKS_THRESHOLD;
}

function getOrderedHotFiles(standId, folder, allFiles, now = new Date(), clicksMap = {}){
  const list = Array.isArray(allFiles) ? allFiles : [];
  if (!isScheduleFolder(standId, folder)){
    return list
      .filter(f => isFileHotWithClicks(standId, f, clicksMap))
      .map(f => ({ ...f, scheduleTag: null }));
  }

  const { today, tomorrow } = getScheduleHotTargetDays(now);
  const todayFiles = [];
  const tomorrowFiles = [];
  const otherHotFiles = [];

  list.forEach(f => {
    if (!f) return;
    if (typeof f.dayOfWeek === 'number'){
      if (f.dayOfWeek === today){
        todayFiles.push({ ...f, scheduleTag: 'сегодня' });
        return;
      }
      if (f.dayOfWeek === tomorrow){
        tomorrowFiles.push({ ...f, scheduleTag: 'завтра' });
        return;
      }
    }
    if (isFileHotWithClicks(standId, f, clicksMap)){
      otherHotFiles.push({ ...f, scheduleTag: null });
    }
  });

  return [...todayFiles, ...tomorrowFiles, ...otherHotFiles];
}

function ensurePhotoModal(){
  let modal = document.getElementById('photo-lightbox');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'photo-lightbox';
  modal.className = 'photo-lightbox hidden';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.innerHTML = `
    <div class="photo-lightbox-backdrop"></div>
    <div class="photo-lightbox-box">
      <button type="button" class="photo-lightbox-close" aria-label="Закрыть">×</button>
      <img class="photo-lightbox-img" alt="" />
      <div class="photo-lightbox-caption"></div>
    </div>
  `;

  const closeModal = () => {
    modal.classList.add('hidden');
    const img = modal.querySelector('.photo-lightbox-img');
    if (img) img.src = '';
  };

  modal.querySelector('.photo-lightbox-backdrop').addEventListener('click', closeModal);
  modal.querySelector('.photo-lightbox-close').addEventListener('click', closeModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')){
      closeModal();
    }
  });

  document.body.appendChild(modal);
  return modal;
}

function openPhotoModal(src, title){
  const modal = ensurePhotoModal();
  const img = modal.querySelector('.photo-lightbox-img');
  const caption = modal.querySelector('.photo-lightbox-caption');
  if (img) img.src = src;
  if (img) img.alt = title || 'Фотография';
  if (caption) caption.textContent = title || '';
  modal.classList.remove('hidden');
}

function createScheduleTagBadge(tagText){
  const badge = document.createElement('span');
  badge.className = 'hot-day-tag';
  if (tagText === 'сегодня') badge.classList.add('is-today');
  if (tagText === 'завтра') badge.classList.add('is-tomorrow');
  badge.textContent = tagText;
  return badge;
}

function buildFileLink(standId, f, options = {}){
  const { showLabel = true, thumbClass = 'file-thumb' } = options;
  const a = document.createElement('a');
  const rawExt = String((f && f.ext) || '').toLowerCase();
  const isPdfByExt = rawExt === '.pdf' || rawExt === 'pdf';
  const scheduleTag = f && f.scheduleTag;

  let href = buildItemHref(standId, f);
  const titleText = (f && (f.title || f.name)) || 'Фотография';

  if (scheduleTag === 'сегодня') a.classList.add('has-today-tag');
  if (scheduleTag === 'завтра') a.classList.add('has-tomorrow-tag');

  if (isImageFile(f, href)){
    a.classList.add('is-photo');
    a.href = href;

    const thumb = document.createElement('img');
    thumb.className = thumbClass;
    thumb.src = href;
    thumb.alt = titleText;
    thumb.loading = 'lazy';

    a.appendChild(thumb);

    if (showLabel || scheduleTag){
      const labelRow = document.createElement('span');
      labelRow.className = 'file-inline-wrap';

      if (showLabel){
        const label = document.createElement('span');
        label.className = 'file-label';
        label.textContent = titleText;
        labelRow.appendChild(label);
      }

      if (scheduleTag){
        labelRow.appendChild(createScheduleTagBadge(scheduleTag));
      }

      a.appendChild(labelRow);
    }

    a.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      recordDocumentClick(standId, f);
      openPhotoModal(href, titleText);
    });

    return a;
  }

  if (isPdfByExt || /\.pdf(\?|$|#)/i.test(href)){
    a.classList.add('is-pdf');
    href = appendPdfToolbarParam(href);
  }

  a.href = href;

  const inlineWrap = document.createElement('span');
  inlineWrap.className = 'file-inline-wrap';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'file-label';
  titleSpan.textContent = titleText;
  inlineWrap.appendChild(titleSpan);

  if (scheduleTag){
    inlineWrap.appendChild(createScheduleTagBadge(scheduleTag));
  }

  a.appendChild(inlineWrap);
  a.addEventListener('click', () => {
    recordDocumentClick(standId, f);
  });

  return a;
}

function appendFilesToContainer(container, standId, files){
  const list = Array.isArray(files) ? files.filter(Boolean) : [];
  if (!list.length) return;

  const docFiles = [];
  const photoFiles = [];

  list.forEach(f => {
    const href = buildItemHref(standId, f);
    if (isImageFile(f, href)){
      photoFiles.push(f);
    } else {
      docFiles.push(f);
    }
  });

  if (docFiles.length > 0){
    const ul = document.createElement('ul');
    ul.className = 'detail-files';
    docFiles.forEach(f => {
      const li = document.createElement('li');
      li.appendChild(buildFileLink(standId, f));
      ul.appendChild(li);
    });
    container.appendChild(ul);
  }

  if (photoFiles.length > 0){
    const grid = document.createElement('div');
    grid.className = 'photo-gallery-5';
    photoFiles.forEach(f => {
      const card = document.createElement('div');
      card.className = 'photo-gallery-item';
      card.appendChild(buildFileLink(standId, f, {
        showLabel: false,
        thumbClass: 'gallery-photo-img'
      }));
      grid.appendChild(card);
    });
    container.appendChild(grid);
  }
}

function updateClock(){
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');

  const timeEl = document.getElementById('clock-time');
  const dateEl = document.getElementById('clock-date');
  const days = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

  if (timeEl && dateEl){
    timeEl.textContent = `${hh}:${mm}:${ss}`;
    dateEl.textContent = `${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}`;
  } else {
    const clockEl = document.getElementById('clock');
    if (clockEl){
      clockEl.innerHTML = `
        <div class="t">${hh}:${mm}:${ss}</div>
        <div class="d">${days[now.getDay()]}, ${now.getDate()} ${months[now.getMonth()]} ${now.getFullYear()}</div>
      `;
    }
  }
}

function renderStands(st){
  MANIFEST_DATA = st;
  const root = document.getElementById('stands');
  if (!root) return;
  root.innerHTML = '';

  const standsMap = (st && st.stands) || {};
  const order     = Array.isArray(st && st.order) ? st.order : Object.keys(standsMap);
  const titles    = (st && st.titles) || {};
  const now       = new Date();
  const clicksMap = loadCleanClicksMap(now.getTime());

  order.forEach(id => {
    const folder = standsMap[id];
    if (!folder) return;

    const card = document.createElement('article');
    card.className = 'stand-card';

    const btnRow = document.createElement('div');
    btnRow.className = 'stand-btn-row';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stand-btn';
    btn.innerHTML = `
      <span>${titles[id] || folder.title || id}</span>
      <span class="stand-arrow">→</span>
    `;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openStandDetail(id);
    });
    btnRow.appendChild(btn);

    const allFiles = [
      ...(Array.isArray(folder.files) ? folder.files : []),
      ...(Array.isArray(folder.subfolders)
        ? folder.subfolders.flatMap(sub => (Array.isArray(sub && sub.files) ? sub.files : []))
        : [])
    ];
    const hotFiles = getOrderedHotFiles(id, folder, allFiles, now, clicksMap);

    card.appendChild(btnRow);

    if (hotFiles.length > 0){
      const hotListEl = document.createElement('ul');
      hotListEl.className = 'hot-list hidden';
      hotFiles.forEach(f => {
        const li = document.createElement('li');
        li.appendChild(buildFileLink(id, f));
        hotListEl.appendChild(li);
      });

      const sideToggle = document.createElement('button');
      sideToggle.type = 'button';
      sideToggle.className = 'hot-side-btn is-closed';
      sideToggle.title = 'Горячие документы';
      sideToggle.setAttribute('aria-label', 'Горячие документы');
      sideToggle.setAttribute('aria-expanded', 'false');
      sideToggle.innerHTML = `
        <span class="hot-side-sign">+</span>
        <span class="hot-side-flame">🔥</span>
      `;

      const signEl = sideToggle.querySelector('.hot-side-sign');

      sideToggle.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isClosed = hotListEl.classList.toggle('hidden');
        sideToggle.setAttribute('aria-expanded', String(!isClosed));
        sideToggle.classList.toggle('is-closed', isClosed);
        if (signEl){
          signEl.textContent = isClosed ? '+' : '-';
        }
      });

      btnRow.appendChild(sideToggle);
      card.appendChild(hotListEl);
    }

    root.appendChild(card);
  });

  if (!root.children.length){
    root.innerHTML = '<div class="loading">Разделы не найдены. Проверьте папку Разделы/</div>';
  }
}

function getHomeView(){
  return document.getElementById('stands-home-view') || document.getElementById('main-view');
}

function getDetailView(){
  return document.getElementById('stand-detail-view') || document.getElementById('detail-view');
}

function getDetailContentEl(){
  return (
    document.getElementById('detail-content') ||
    document.querySelector('#stand-detail-view .detail-list-wrap') ||
    document.querySelector('#detail-view .detail-list-wrap')
  );
}

function openStandDetail(standId){
  if (!MANIFEST_DATA || !MANIFEST_DATA.stands || !MANIFEST_DATA.stands[standId]) return;
  CURRENT_STAND_ID = standId;

  const folder = MANIFEST_DATA.stands[standId];
  const titleText = (MANIFEST_DATA.titles && MANIFEST_DATA.titles[standId]) || folder.title || standId;

  const mainView = getHomeView();
  const detailView = getDetailView();
  const detailTitle = document.getElementById('detail-title');
  const detailContent = getDetailContentEl();

  if (mainView) mainView.classList.add('hidden');
  if (detailView) detailView.classList.remove('hidden');
  if (detailTitle) detailTitle.textContent = titleText;
  if (!detailContent) return;

  detailContent.innerHTML = '';

  const rootFiles = Array.isArray(folder.files) ? folder.files : [];
  const subfolders = Array.isArray(folder.subfolders) ? folder.subfolders : [];

  if (rootFiles.length > 0){
    const rootBlock = document.createElement('div');
    rootBlock.className = 'root-files-block';
    appendFilesToContainer(rootBlock, standId, rootFiles);
    detailContent.appendChild(rootBlock);
  }

  if (subfolders.length > 0){
    const colsWrap = document.createElement('div');
    colsWrap.className = 'subfolder-columns';
    colsWrap.style.setProperty('--sub-cols', String(subfolders.length));

    subfolders.forEach(sub => {
      if (!sub) return;
      const subFiles = Array.isArray(sub.files) ? sub.files : [];
      const col = document.createElement('section');
      col.className = hasPhotoFiles(standId, subFiles)
        ? 'subfolder-col has-photos'
        : 'subfolder-col';

      const h3 = document.createElement('h3');
      h3.className = 'subfolder-title';
      h3.textContent = sub.title || sub.name || 'Подраздел';
      col.appendChild(h3);

      if (subFiles.length > 0){
        appendFilesToContainer(col, standId, subFiles);
      } else {
        const empty = document.createElement('div');
        empty.className = 'empty-detail';
        empty.textContent = 'Нет документов';
        col.appendChild(empty);
      }

      colsWrap.appendChild(col);
    });

    detailContent.appendChild(colsWrap);
  }

  if (rootFiles.length === 0 && subfolders.length === 0){
    const empty = document.createElement('div');
    empty.className = 'empty-detail';
    empty.textContent = 'В этом разделе пока нет документов.';
    detailContent.appendChild(empty);
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
}

function goHome(){
  CURRENT_STAND_ID = null;
  const mainView = getHomeView();
  const detailView = getDetailView();
  if (detailView) detailView.classList.add('hidden');
  if (mainView) mainView.classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function loadManifest(){
  try {
    const res = await fetch(`${MANIFEST_URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    renderStands(data);
    if (CURRENT_STAND_ID && data && data.stands && data.stands[CURRENT_STAND_ID]){
      openStandDetail(CURRENT_STAND_ID);
    }
  } catch (err){
    const root = document.getElementById('stands');
    if (root){
      root.innerHTML = `<div class="loading">Не удалось загрузить манифест: ${err.message}</div>`;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const crestBtn = document.getElementById('home-crest-btn') || document.getElementById('crest-home');
  if (crestBtn) crestBtn.addEventListener('click', goHome);

  const backBtn = document.getElementById('back-to-stands') || document.getElementById('back-btn');
  if (backBtn) backBtn.addEventListener('click', goHome);

  try {
    updateClock();
  } catch (_) {}
  setInterval(() => {
    try { updateClock(); } catch (_) {}
  }, 1000);

  loadManifest();
  setInterval(loadManifest, 60000);
});