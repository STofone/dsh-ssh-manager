import assert from 'node:assert/strict';
import test from 'node:test';
import {
  connectionAdmits,
  isLoopbackAddress,
  isLoopbackHostname,
  isLoopbackRequest,
  isRequestTrusted,
} from '../lib/connection-trust.js';

function request({ address = '127.0.0.1', host = '127.0.0.1:3079', headers = {} } = {}) {
  return {
    socket: { remoteAddress: address },
    headers: { host, ...headers },
  };
}

test('isLoopbackAddress accepts the loopback families only', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('127.255.0.8'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('10.0.0.1'), false);
  assert.equal(isLoopbackAddress('127.0.0.256'), false);
  assert.equal(isLoopbackAddress('127.0.0'), false);
  assert.equal(isLoopbackAddress(undefined), false);
});

test('isLoopbackHostname only names loopback authorities', () => {
  assert.equal(isLoopbackHostname('localhost'), true);
  assert.equal(isLoopbackHostname('[::1]'), true);
  assert.equal(isLoopbackHostname('127.0.0.1'), true);
  assert.equal(isLoopbackHostname('example.com'), false);
  assert.equal(isLoopbackHostname('localhost.example.com'), false);
});

test('isLoopbackRequest accepts a plain same-origin loopback browser request', () => {
  assert.equal(isLoopbackRequest(request()), true);
  assert.equal(
    isLoopbackRequest(
      request({
        address: '::1',
        host: 'localhost:3079',
        headers: { origin: 'http://localhost:3079', 'sec-fetch-site': 'same-origin' },
      }),
    ),
    true,
  );
  assert.equal(
    isLoopbackRequest(
      request({
        host: '[::1]:3079',
        headers: { origin: 'http://[::1]:3079' },
      }),
    ),
    true,
  );
});

test('isLoopbackRequest refuses proxied and cross-site requests', () => {
  assert.equal(isLoopbackRequest(request({ headers: { 'x-forwarded-for': '127.0.0.1' } })), false);
  assert.equal(isLoopbackRequest(request({ headers: { 'cf-connecting-ip': '127.0.0.1' } })), false);
  assert.equal(isLoopbackRequest(request({ headers: { 'sec-fetch-site': 'cross-site' } })), false);
  assert.equal(
    isLoopbackRequest(request({ headers: { origin: 'http://evil.example' } })),
    false,
  );
  assert.equal(isLoopbackRequest(request({ host: 'evil.example' })), false);
  assert.equal(isLoopbackRequest(request({ address: '192.168.3.9' })), false);
  assert.equal(
    isLoopbackRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
    }),
    false,
  );
});

test('connectionAdmits understands both admit() and requestRejection()', () => {
  const req = request();
  assert.equal(connectionAdmits(undefined, req), false);
  assert.equal(connectionAdmits({ admit: () => ({ peer: { id: 'browser' } }) }, req), true);
  assert.equal(connectionAdmits({ admit: () => ({ rejection: 'unauthorized' }) }, req), false);
  assert.equal(connectionAdmits({ admit: () => ({}) }, req), false);
  assert.equal(connectionAdmits({ admit: () => ({ peer: undefined }) }, req), false);
  assert.equal(connectionAdmits({ requestRejection: () => undefined }, req), true);
  assert.equal(connectionAdmits({ requestRejection: () => 'denied' }, req), false);
  assert.equal(
    connectionAdmits(
      {
        admit: () => {
          throw new Error('boom');
        },
      },
      req,
    ),
    false,
  );
});

test('isRequestTrusted accepts either the DSH connection or the loopback fence', () => {
  const loopback = request();
  const remote = request({ address: '10.0.0.9', host: '10.0.0.2:3079' });
  assert.equal(isRequestTrusted(undefined, loopback), true);
  assert.equal(isRequestTrusted(undefined, remote), false);
  assert.equal(
    isRequestTrusted({ admit: () => ({ peer: { id: 'p' } }) }, remote),
    true,
  );
  assert.equal(
    isRequestTrusted({ admit: () => ({ rejection: 'nope' }) }, remote),
    false,
  );
});
