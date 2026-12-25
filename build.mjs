// Joins the modules into one index.html that opens with a double-click and needs no server.
import { readFileSync, writeFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const js = ['src/sim.js', 'src/designs.js', 'ai/designs.js', 'src/search.js', 'src/story.js', 'results.js', 'src/page.js']
  .map((p) => read(p).replace(/^import .*;\n/gm, '').replace(/^export /gm, '')).join('\n');
if (/<\/script/i.test(js)) throw new Error('a module contains </script>');
const html = read('src/page.html').replace('/*CSS*/', () => read('src/page.css')).replace('/*JS*/', () => js);
writeFileSync(new URL('index.html', import.meta.url), html);

// The README table is generated too, so it cannot drift from the results.
const { DESIGNS } = await import('./src/designs.js'), { RESULTS } = await import('./results.js');
const enough = (r) => (r.link.includes('case=poor') ? '0: the customer being short of money is enough' : '0: a closed account is enough');
const table = DESIGNS.map((d) => {
  const r = RESULTS[d.id], fewest = r.fewest === null ? 'Not broken' : r.fewest === 0 ? enough(r) : r.fewest;
  return `| ${d.name} | ${d.flaw || 'None found'} | ${fewest} | ${r.one.broken} of ${r.one.tried} |`;
}).join('\n');
const readme = read('README.md').replace(/(<!-- table -->\n)[\s\S]*?(\n<!-- end -->)/, (_, a, b) => `${a}| Design | The mistake | Fewest faults to break it | Runs that go wrong with one fault |\n|---|---|---|---|\n${table}${b}`);
writeFileSync(new URL('README.md', import.meta.url), readme);
console.log(`index.html ${(html.length / 1024).toFixed(0)} KB`);
