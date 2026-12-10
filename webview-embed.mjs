const protocol = 'step3c-webview/1';
const ownKeys = (value, allowed) => value && Object.getPrototypeOf(value) === Object.prototype &&
 Object.keys(value).every(key => allowed.includes(key));

export function connectWebView({owner, open, describe, fit, section}) {
 if (!owner || window.parent === window) return;
 const parent = window.parent;
 let busy = false;
 const operations = {
  'document.describe': args => {
   if (!ownKeys(args, [])) throw Error('Document description takes no arguments.');
   return describe();
  },
  'file.open': args => {
   if (!ownKeys(args, ['file']) || !(args.file instanceof File)) throw Error('Pass one local File.');
   return open(args.file);
  },
  'view.fit': args => {
   if (!ownKeys(args, [])) throw Error('Fit takes no arguments.');
   return fit();
  },
  'view.section': args => {
   if (!ownKeys(args, ['enabled', 'axis', 'fraction', 'flip']) || typeof args.enabled !== 'boolean' ||
    (args.axis !== undefined && !['x', 'y', 'z'].includes(args.axis)) ||
    (args.fraction !== undefined && (!Number.isFinite(args.fraction) || args.fraction < 0 || args.fraction > 1)) ||
    (args.flip !== undefined && typeof args.flip !== 'boolean')) throw Error('Invalid section settings.');
   return section(args);
  },
 };
 window.addEventListener('message', async event => {
  if (event.source !== parent || event.origin !== owner) return;
  const request = event.data;
  if (!request || request.protocol !== protocol || typeof request.id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(request.id)) return;
  const respond = payload => parent.postMessage({protocol, id: request.id, ...payload}, owner);
  if (typeof request.operation !== 'string' || !Object.hasOwn(operations, request.operation)) {
   respond({error: {code: 'unsupported', message: 'Unknown viewer operation.'}});
   return;
  }
  if (busy) {
   respond({error: {code: 'busy', message: 'The viewer is handling another request.'}});
   return;
  }
  busy = true;
  try {
   const result = await operations[request.operation](request.args === undefined ? {} : request.args);
   respond({result});
  } catch (error) {
   respond({error: {code: 'viewer_error', message: String(error?.message || 'Local viewer operation failed.').slice(0, 512)}});
  } finally {
   busy = false;
  }
 });
 parent.postMessage({protocol, event: 'ready'}, owner);
}
