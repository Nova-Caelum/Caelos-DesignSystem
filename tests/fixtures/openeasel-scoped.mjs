// A small test catalog with an explicit platform on every dependency.
export function scoped() {
  const color = { $type: 'color', $value: '#123456',
    $extensions: { 'app.caelos': { platform: 'shared', status: 'canon', lifecycle: 'promoted' } } };
  const catalog = { purposes: { title: '{ink.shared.title}' },
    ink: { shared: { title: color, icon: structuredClone(color) } } };
  const source = '<nav aria-label={label}>{items.map(item => <button className="title" type="button" ' +
    'key={item.id} disabled={item.disabled} onClick={() => onSelect(item.id)}>{item.label}</button>)}</nav>';
  const bindings = [{ part: 'n2', state: 'default', pointer: '/styles/0/role',
    selector: '.title', property: 'color', purpose: '/purposes/title' }];
  return { source, css: '.title{color:var(--ink-shared-title)}', catalog, bindings, platform: 'desktop',
    revision: 'scoped-v1', region: { id: 'choices', offset: source.indexOf('<nav') } };
}
