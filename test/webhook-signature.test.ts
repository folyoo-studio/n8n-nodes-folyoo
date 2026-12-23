// The node's signature check against the vectors of Folyoo's own signer: the Standard Webhooks reference vector its test
// uses, and a rotated delivery it produced with two signatures.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { signedHeadersOf, TIMESTAMP_TOLERANCE_SECONDS, webhookSignatureValid } from '../dist/lib/webhook-signature.js';

const atSecond = (seconds: number): Date => new Date(seconds * 1000);

// github.com/standard-webhooks/standard-webhooks, libraries/go/webhook_test.go, TestWebhookSign; Folyoo's
// signer is held to the same vector.
const REFERENCE = {
  secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
};

// Produced by Folyoo's signer, `webhookHeaders(id, body, [current, previous], 2026-12-19T10:15:00Z)`: a delivery during a
// secret rotation, with a non-ASCII body. The secrets are fixed test bytes (0x07 and 0x09 repeated), not real ones.
const ROTATED = {
  current: `whsec_${Buffer.alloc(32, 0x07).toString('base64')}`,
  previous: `whsec_${Buffer.alloc(32, 0x09).toString('base64')}`,
  body: '{"id":"evt_cm4call","type":"call.completed","version":1,"occurredAt":"2026-12-19T10:15:00.000Z","data":{"call":{"id":"cm4call"},"requests":[{"concern":"Rückruf wegen der Heizung"}]}}',
  headers: {
    'webhook-id': 'evt_cm4call',
    'webhook-timestamp': '1797675300',
    'webhook-signature': 'v1,whMKzEP05ssUsMxMm2RgHdaWuQpTJe7778l/sc/weck= v1,M/xZqmMEyVm+EWF/QciUXU67Pi9bVo3gsSSga2zM3Wo=',
  },
};

const reference = { id: REFERENCE.id, timestamp: String(REFERENCE.timestamp), signature: REFERENCE.signature };
const referenceNow = atSecond(REFERENCE.timestamp);
const rotatedNow = atSecond(1797675300);

describe('the signature check', () => {
  it('accepts the Standard Webhooks reference vector', () => {
    assert.equal(webhookSignatureValid(REFERENCE.secret, reference, REFERENCE.body, referenceNow), true);
    assert.equal(webhookSignatureValid(REFERENCE.secret, reference, Buffer.from(REFERENCE.body), referenceNow), true);
  });

  it('refuses a tampered body, id or time, and another secret', () => {
    assert.equal(webhookSignatureValid(REFERENCE.secret, reference, REFERENCE.body.replace('2432', '2433'), referenceNow), false);
    assert.equal(webhookSignatureValid(REFERENCE.secret, { ...reference, id: 'msg_other' }, REFERENCE.body, referenceNow), false);
    assert.equal(webhookSignatureValid(REFERENCE.secret, { ...reference, timestamp: String(REFERENCE.timestamp + 1) }, REFERENCE.body, referenceNow), false);
    assert.equal(webhookSignatureValid(ROTATED.current, reference, REFERENCE.body, referenceNow), false);
  });

  it('accepts a rotated delivery with either secret, as UTF-8 bytes', () => {
    const headers = signedHeadersOf(ROTATED.headers);
    for (const secret of [ROTATED.current, ROTATED.previous]) {
      assert.equal(webhookSignatureValid(secret, headers, Buffer.from(ROTATED.body, 'utf8'), rotatedNow), true);
      assert.equal(webhookSignatureValid(secret, headers, ROTATED.body, rotatedNow), true);
    }
    assert.equal(webhookSignatureValid(ROTATED.current, headers, Buffer.from(ROTATED.body, 'latin1'), rotatedNow), false);
    const onlyPrevious = { ...headers, signature: ROTATED.headers['webhook-signature'].split(' ')[1] };
    assert.equal(webhookSignatureValid(ROTATED.current, onlyPrevious, ROTATED.body, rotatedNow), false);
  });

  it('refuses a delivery more than five minutes old or ahead', () => {
    const headers = signedHeadersOf(ROTATED.headers);
    for (const skew of [TIMESTAMP_TOLERANCE_SECONDS, -TIMESTAMP_TOLERANCE_SECONDS]) {
      assert.equal(webhookSignatureValid(ROTATED.current, headers, ROTATED.body, atSecond(1797675300 + skew)), true);
    }
    for (const skew of [TIMESTAMP_TOLERANCE_SECONDS + 1, -TIMESTAMP_TOLERANCE_SECONDS - 1]) {
      assert.equal(webhookSignatureValid(ROTATED.current, headers, ROTATED.body, atSecond(1797675300 + skew)), false);
    }
  });

  it('refuses missing or repeated headers, other versions and secrets that are not whsec_', () => {
    const headers = signedHeadersOf(ROTATED.headers);
    assert.equal(webhookSignatureValid(ROTATED.current, { ...headers, signature: undefined }, ROTATED.body, rotatedNow), false);
    assert.equal(webhookSignatureValid(ROTATED.current, { ...headers, timestamp: '1797675300.0' }, ROTATED.body, rotatedNow), false);
    assert.equal(webhookSignatureValid(ROTATED.current, { ...headers, signature: headers.signature?.replaceAll('v1,', 'v2,') }, ROTATED.body, rotatedNow), false);
    assert.equal(webhookSignatureValid(ROTATED.current.slice('whsec_'.length), headers, ROTATED.body, rotatedNow), false);
    assert.equal(webhookSignatureValid('whsec_', headers, ROTATED.body, rotatedNow), false);
    assert.equal(signedHeadersOf({ ...ROTATED.headers, 'webhook-signature': ['v1,a', 'v1,b'] }).signature, undefined);
  });
});
