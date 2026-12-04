const KEY = 'step1-unit-settings';
const defaults = Object.freeze({length:'mm', angle:'deg', decimals:4, style:'trim', separator:'locale'});
const scales = {mm:1, cm:10, m:1000, in:25.4};
export function normalizeUnitSettings(value = {}) {
  value = value && typeof value === 'object' ? value : {};
  return {length:Object.hasOwn(scales,value.length)?value.length:defaults.length,
    angle:['deg','rad'].includes(value.angle)?value.angle:defaults.angle,
    decimals:Number.isInteger(value.decimals)&&value.decimals>=0&&value.decimals<=8?value.decimals:defaults.decimals,
    style:value.style==='fixed'?'fixed':defaults.style,
    separator:['dot','comma'].includes(value.separator)?value.separator:defaults.separator};
}
let settings = defaults;
try { settings = normalizeUnitSettings(JSON.parse(globalThis.localStorage?.getItem(KEY) || '{}')); } catch {}
export function getUnitSettings() { return {...settings}; }
export function setUnitSettings(value) {
  settings = normalizeUnitSettings({...settings,...value});
  try { globalThis.localStorage?.setItem(KEY,JSON.stringify(settings)); } catch {}
  globalThis.window?.dispatchEvent(new Event('step1-units-changed'));
  return getUnitSettings();
}
function factor(kind) {
  const length = scales[settings.length];
  if(kind==='length') return length;
  if(kind==='area') return length**2;
  if(kind==='volume') return length**3;
  if(kind==='curvature') return 1/length;
  if(kind==='angle') return settings.angle==='rad'?180/Math.PI:1;
  throw Error('Unknown quantity: '+kind);
}
export function fromCanonical(value, kind) { return Number(value)/factor(kind); }
export function toCanonical(value, kind) { return Number(value)*factor(kind); }
export function unitLabel(kind) {
  if(kind==='angle') return settings.angle==='rad'?'rad':'°';
  return settings.length+({length:'',area:'²',volume:'³',curvature:'⁻¹'}[kind]??'');
}
export function formatValue(value, kind, withUnit=true) {
  const locale={dot:'en-US',comma:'de-DE'}[settings.separator];
  const text=fromCanonical(value,kind).toLocaleString(locale,{
    minimumFractionDigits:settings.style==='fixed'?settings.decimals:0,
    maximumFractionDigits:settings.decimals,
  });
  return text+(withUnit?' '+unitLabel(kind):'');
}
