fetch('../tome.json', { cache: 'no-store' }).then((r) => r.json()).then((s) => {
  const web = (s.web || s.api.replace('://api.', '://')).replace(/\/$/, '');
  document.querySelectorAll('a[href^="/"]').forEach((a) => { a.href = web + a.getAttribute('href'); });
}).catch(() => {});
