import test from 'node:test';
import assert from 'node:assert/strict';
import { AnacSource, SourceError, normalizeSourcePath } from '../src/data/source.js';

const first = 'a'.repeat(40), second = 'b'.repeat(40);
const file = 'docs/example.yaml';
const json = value => new Response(JSON.stringify(value));

test('browser fetch keeps its global receiver when called from the source instance', async () => {
  const source = new AnacSource({ fetch: async function (url) {
    assert.equal(this, globalThis, 'Native browser fetch rejects an AnacSource receiver');
    return url.endsWith('branches/main')
      ? json({commit:{sha:first}})
      : json({tree:[{type:'blob',path:file}],truncated:false});
  }});
  assert.equal((await source.initialize()).commit, first);
});

test('all files are pinned to one commit and duplicate requests share the same download', async () => {
  const calls = [];
  const source = new AnacSource({ fetch: async url => {
    calls.push(url);
    if (url.endsWith('branches/main')) return json({commit:{sha:first}});
    if (url.includes('/git/trees/')) return json({sha:'c'.repeat(40),tree:[{type:'blob',path:file}],truncated:false});
    assert.ok(url.includes(`/${first}/`));
    return new Response('openapi: 3.0.3');
  }});
  await Promise.all([source.initialize(), source.initialize()]);
  assert.deepEqual(await Promise.all([source.readText(file),source.readText(file)]), ['openapi: 3.0.3','openapi: 3.0.3']);
  assert.equal(calls.length, 3);
});

test('refresh detects a new commit, replaces the tree and does not reuse old file bytes', async () => {
  let current=first;
  const source = new AnacSource({ fetch: async url => url.endsWith('branches/main')
    ? json({commit:{sha:current}}) : url.includes('/git/trees/')
      ? json({sha:current,tree:[{path:file,type:'blob'}]}) : new Response(current) });
  await source.initialize();
  assert.equal(await source.readText(file),first);
  current=second;
  assert.equal((await source.initialize({refresh:true})).changed,true);
  assert.equal(await source.readText(file),second);
});

test('a failed or truncated refresh never replaces a previously usable snapshot', async () => {
  let truncated=false;
  const source = new AnacSource({fetch:async url => url.endsWith('branches/main')
    ? json({commit:{sha:truncated?second:first}}) : json({tree:[{path:file,type:'blob'}],truncated}) });
  await source.initialize();
  truncated=true;
  await assert.rejects(source.initialize({refresh:true}), /incompleto/);
  assert.equal(source.commit,first);
  const fallback=await source.initialize({refresh:true,allowStale:true});
  assert.equal(fallback.stale,true);
  assert.equal(fallback.commit,first);
});

test('rate-limit errors expose the reset time and do not request credentials', async () => {
  const source=new AnacSource({fetch:async()=>new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'2000000000'}})});
  await assert.rejects(source.initialize(), error => error instanceof SourceError && error.status===403 && error.resetAt==='2033-05-18T03:33:20.000Z');
});

test('references stay inside the official repository and relative paths are resolved correctly', () => {
  assert.equal(normalizeSourcePath('../shared.yaml','docs/schede/AD3.yaml'),'docs/shared.yaml');
  assert.equal(normalizeSourcePath('https://raw.githubusercontent.com/anticorruzione/npa/main/docs/data.yaml#/x'),'docs/data.yaml');
  for(const path of ['../../secrets','https://example.com/a.yaml','https://raw.githubusercontent.com/other/npa/main/a','//example.com/a','docs/%2Fprivate']) {
    assert.throws(()=>normalizeSourcePath(path),SourceError);
  }
});

test('an optional cache failure still downloads a file; returned buffers cannot mutate the cache', async () => {
  const source=new AnacSource({cache:{get(){throw Error('disabled')},set(){throw Error('quota')}},fetch:async url=>url.endsWith('branches/main')?json({commit:{sha:first}}):url.includes('/git/trees/')?json({tree:[{path:file,type:'blob'}]}):new Response('abc')});
  await source.initialize();
  new Uint8Array(await source.readBytes(file))[0]=0;
  assert.equal(await source.readText(file),'abc');
});
