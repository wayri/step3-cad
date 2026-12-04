import {icon} from './ui-icons.mjs';

const normalize = value => String(value ?? '').normalize('NFKD')
  .replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function indexSearchEntry(entry) {
  const name = normalize(entry.name);
  return {...entry, nameKey: name, searchKey: normalize([name, entry.keywords, ...entry.path].join(' '))};
}

export function findSearchEntries(index, query, limit = 12) {
  const phrase = normalize(query);
  if (!phrase) return index.filter(entry => entry.suggested).slice(0, limit);
  const terms = phrase.split(' ');
  const matches = [];
  for (const entry of index) {
    if (!terms.every(term => entry.searchKey.includes(term))) continue;
    const titleWords = entry.nameKey.split(' ');
    const rank = entry.nameKey === phrase ? 100 : entry.nameKey.startsWith(phrase) ? 75 :
      entry.nameKey.includes(phrase) ? 55 : 0;
    const score = rank + terms.reduce((sum, term) => sum +
      (titleWords.some(word => word.startsWith(term)) ? 8 : entry.nameKey.includes(term) ? 4 : 0), 0);
    matches.push({entry, score});
  }
  matches.sort((a, b) => b.score - a.score);
  return matches.slice(0, limit).map(match => match.entry);
}

const controlSelector = 'button, select, textarea, input:not([type=hidden], [type=file])';

// Discover controls from their actual labels while the containing panel is closed.
export function panelSearchEntries(root, path, reveal, symbol) {
  if (!root) return [];
  const entries = [];
  for (const control of root.querySelectorAll(controlSelector)) {
    const hidden = control.closest('[hidden]');
    if ((hidden && hidden !== root && root.contains(hidden)) || getComputedStyle(control).display === 'none') continue;
    const labels = Array.from(control.labels ?? [], label => label.textContent.trim()).join(' ');
    const label = control.getAttribute('aria-label') || labels || control.title ||
      (control.tagName === 'BUTTON' ? control.textContent : '');
    const name = label?.replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const choices = Array.from(control.options ?? [], option => option.textContent).join(' ');
    entries.push({
      name, path, symbol, keywords: [labels, control.title, choices].join(' '),
      activate: async () => {
        await reveal();
        if (!control.getClientRects().length || control.matches(':disabled')) return;
        control.scrollIntoView({block: 'nearest', inline: 'nearest'});
        control.focus({preventScroll: true});
      },
    });
  }
  return entries;
}

export function installWorkspaceSearch(root, collect, reportError) {
  const trigger = root.querySelector('button');
  const popup = root.querySelector('.workspace-search-popup');
  const input = popup.querySelector('input');
  const list = popup.querySelector('[role=listbox]');
  const status = popup.querySelector('[role=status]');
  let index = [], results = [], active = -1, previousFocus;

  function setActive(position, scroll = false) {
    active = results.length ? (position + results.length) % results.length : -1;
    list.querySelectorAll('[role=option]').forEach((row, i) =>
      row.setAttribute('aria-selected', String(i === active)));
    if (active < 0) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    const row = list.children[active];
    input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({block: 'nearest'});
  }

  function render() {
    results = findSearchEntries(index, input.value);
    list.replaceChildren();
    results.forEach((entry, i) => {
      const row = document.createElement('div');
      row.id = 'workspace-search-result-' + i;
      row.setAttribute('role', 'option');
      const text = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = entry.name;
      const path = document.createElement('small');
      path.textContent = entry.path.join(' › ');
      text.append(name, path);
      row.append(icon(entry.symbol ?? 'search'), text);
      row.addEventListener('pointerdown', event => event.preventDefault());
      row.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') setActive(i); });
      row.addEventListener('click', () => activate(entry));
      list.append(row);
    });
    list.scrollTop = 0;
    status.textContent = results.length ? `${results.length} result${results.length === 1 ? '' : 's'}` : 'No matching controls or project items.';
    status.classList.toggle('search-status-hidden', results.length > 0);
    setActive(0);
  }

  function close(restore) {
    if (popup.hidden) return;
    popup.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-expanded', 'false');
    if (restore) (previousFocus?.isConnected && previousFocus.getClientRects().length ? previousFocus : trigger).focus();
    results = [];
    index = [];
  }

  async function activate(entry) {
    close(true);
    try { await entry.activate(); }
    catch (error) { reportError(error.message); }
  }

  function open() {
    if (popup.hidden) {
      previousFocus = document.activeElement;
      index = collect().map(indexSearchEntry);
      input.value = '';
      popup.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      input.setAttribute('aria-expanded', 'true');
      render();
    }
    input.focus();
  }

  trigger.addEventListener('click', () => popup.hidden ? open() : close(true));
  input.addEventListener('input', render);
  input.addEventListener('compositionend', render);
  root.addEventListener('focusout', event => {
    if (event.relatedTarget && !root.contains(event.relatedTarget)) close(false);
  });
  document.addEventListener('pointerdown', event => { if (!root.contains(event.target)) close(false); });
  document.addEventListener('keydown', event => {
    if (event.target.closest?.('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      event.stopPropagation();
      open();
      return;
    }
    if (popup.hidden || !root.contains(event.target) || event.isComposing) return;
    if (!['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
    if (event.key === 'ArrowDown') setActive(active + 1, true);
    if (event.key === 'ArrowUp') setActive(active - 1, true);
    if (event.key === 'Enter' && results[active]) activate(results[active]);
  }, true);
}
