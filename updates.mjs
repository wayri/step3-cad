export const BASE_VERSION = '0.2.15';
const repository = 'https://github.com/wayri/step3-cad';
const day = 86400000;

export function newer(candidate, current) {
  const parts = value => /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:\.\d{1,5})?$/.test(value) ? value.split('.').map(Number) : null;
  const a = parts(candidate), b = parts(current);
  if (!a || !b) return false;
  for (let i=0;i<4;i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff > 0;
  }
  return false;
}

export async function latestRelease(fetcher = fetch) {
  const response = await fetcher('https://api.github.com/repos/wayri/step3-cad/releases/latest',{
    credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store',
    redirect:'error', signal:AbortSignal.timeout(8000)
  });
  if (!response.ok) throw Error('Release check unavailable');
  const release = await response.json();
  if (release.draft || release.prerelease || !/^v\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(release.tag_name)) throw Error('Invalid release');
  return release.tag_name.slice(1);
}

export function installUpdates($, runtime, protocol) {
  const manifest = runtime?.getManifest?.();
  const firefox = protocol === 'moz-extension:';
  const chromeStore = protocol === 'chrome-extension:' && runtime?.id === 'cpbagpgkkonncpljllbpcboimhcjechj';
  const version = manifest?.version || BASE_VERSION;
  const check = $('update-check'), status = $('update-status'), link = $('update-link');
  const auto = $('update-auto'), help = $('help-toggle');
  const key = 'step3-release-check';
  const read = () => {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
  };
  const save = data => {
    try { localStorage.setItem(key,JSON.stringify(data)); }
    catch { auto.checked = false; status.textContent = 'Preferences unavailable. Check manually.'; }
  };
  const available = (next, staged=false) => {
    if (!newer(next,version)) return false;
    help.classList.add('update-ready');
    help.title = 'Update available · Help → About';
    status.textContent = staged ? 'Version '+next+' ready. Save work and close all viewer tabs to finish updating.'
      : 'Version '+next+' available. Save your projects before upgrading.';
    if (!staged) link.href = repository+'/releases/tag/v'+next;
    return true;
  };
  $('about-build').textContent = manifest ? 'Browser extension · '+version : 'Local workspace · '+version;
  if (chromeStore || firefox) {
    $('update-choice').hidden = true;
    status.textContent = 'Your browser manages automatic updates. Save work before restarting.';
    link.textContent = 'Store listing ↗';
    link.href = firefox ? 'https://addons.mozilla.org/firefox/addon/step1-cad-viewer/' :
      'https://chromewebstore.google.com/detail/'+runtime.id;
    runtime?.onUpdateAvailable?.addListener(({version})=>{
      if (available(version,true)) check.hidden = true;
    });
    if (firefox || !runtime?.requestUpdateCheck) {
      check.hidden = true;
      status.textContent += firefox ? ' Manual check in Add-ons Manager → Tools → Check for Updates.' : '';
      return;
    }
    check.onclick = async () => {
      check.disabled = true;
      try {
        const result = await runtime.requestUpdateCheck();
        if (!available(result.version,true)) status.textContent = result.status === 'no_update'
          ? 'Chrome found no update.' : 'Chrome is limiting checks. Try again later.';
      } catch { status.textContent = 'Chrome could not check for updates.'; }
      finally { check.disabled = false; }
    };
    return;
  }
  auto.checked = read().enabled === true;
  const poll = async manual => {
    if (check.disabled) return;
    const last = read();
    if (!manual && (!auto.checked || document.hidden)) return;
    if (!manual && last.time <= Date.now() && Date.now()-last.time < day) {
      if (!available(last.version)) status.textContent = last.version ? 'No newer stable release at last check.' : 'Last check failed. Retry manually.';
      return;
    }
    check.disabled = true;
    status.textContent = 'Checking GitHub…';
    let next = null;
    try {
      next = await latestRelease();
      if (!available(next)) status.textContent = 'No newer stable release.';
    } catch { status.textContent = 'Check failed. You can keep working offline.'; }
    finally {
      if (auto.checked) save({enabled:true,time:Date.now(),version:next});
      check.disabled = false;
    }
  };
  check.onclick = () => poll(true);
  auto.onchange = () => { save({enabled:auto.checked}); if (auto.checked) poll(false); };
  document.addEventListener('visibilitychange',()=>poll(false));
  setInterval(()=>poll(false),3600000);
  poll(false);
}
