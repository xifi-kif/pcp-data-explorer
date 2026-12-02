import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeDmnOutput, parseDmn } from '../src/data/dmn.js';

test('decodes an ANAC JSON-string output and retains its exact source', () => {
  const error = { idTipologica: 'errori', codice: 'REG20_1' };
  const raw = `  ${JSON.stringify(JSON.stringify(error))}\n`;
  assert.deepEqual(decodeDmnOutput(raw), { raw, value: error, errorCodes: ['REG20_1'] });
});

test('recognizes error references inside lists and deduplicates codes', () => {
  const raw = JSON.stringify([
    { idTipologica: 'errori', codice: 'REG7' },
    { idTipologica: 'errori', codice: 'ERR2' },
    { idTipologica: 'errori', codice: 'REG7' },
    { idTipologica: 'codiceScheda', codice: 'AD3' },
  ]);
  assert.deepEqual(decodeDmnOutput(raw).errorCodes, ['REG7', 'ERR2']);
});

test('retains arbitrary FEEL as text and never evaluates it', () => {
  const feel = 'if appalto.importo > 0 then "REG7" else null';
  assert.deepEqual(decodeDmnOutput(feel), { raw: feel, value: feel, errorCodes: [] });
  assert.deepEqual(decodeDmnOutput(''), { raw: '', value: '', errorCodes: [] });
});

test('does not coerce ordinary JSON string outputs into other value types', () => {
  for (const value of ['42', 'true', 'null', 'testo con \\"virgolette\\"']) {
    assert.equal(decodeDmnOutput(JSON.stringify(value)).value, value);
  }
  assert.equal(decodeDmnOutput('false').value, false);
  assert.equal(decodeDmnOutput('null').value, null);
  assert.deepEqual(decodeDmnOutput('"REG7"').errorCodes, ['REG7']);
});

test('rejects empty documents and reports a missing DOM implementation', () => {
  assert.throws(() => parseDmn(''), /vuoto/);
  assert.throws(() => parseDmn(null), /vuoto/);
  assert.throws(() => parseDmn('<definitions/>', null), /DOMParser non disponibile/);
});

test('turns parser exceptions into an explanatory XML error', () => {
  class RejectingParser {
    parseFromString() { throw new Error('Unclosed tag'); }
  }
  assert.throws(() => parseDmn('<definitions>', RejectingParser), /XML DMN non valido: Unclosed tag/);
});

test('rejects DTD declarations before invoking the parser', () => {
  class NeverCalled {
    parseFromString() { assert.fail('A DTD must not reach the XML parser'); }
  }
  assert.throws(() => parseDmn('<!DOCTYPE definitions><definitions/>', NeverCalled), /DOCTYPE/);
});
