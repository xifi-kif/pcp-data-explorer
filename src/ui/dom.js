export function element(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(text, action, className = 'button') {
  const node = element('button', className, text);
  node.type = 'button'; node.addEventListener('click', action); return node;
}
export function externalLink(text, href, className = '') {
  const node = element('a', className, text);
  node.href = href; node.target = '_blank'; node.rel = 'noopener noreferrer'; return node;
}
export function downloadCsv(name, headers, rows) {
  const quote = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const text = '\uFEFF' + [headers, ...rows].map(row => row.map(quote).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], {type:'text/csv;charset=utf-8'}));
  const anchor = element('a'); anchor.href=url; anchor.download=name;
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function mapPool(items, concurrency, callback) {
  const results=new Array(items.length); let cursor=0;
  await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{
    while(cursor<items.length) { const i=cursor++; results[i]=await callback(items[i],i); }
  }));
  return results;
}
