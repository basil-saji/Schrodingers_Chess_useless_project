import { afterEach, expect, it, vi } from 'vitest';
import { checkMultiplayerProtocol, createMultiplayerGame } from './api';
import { isBrowserApiKey, multiplayerActions, multiplayerDatabaseProtocol, multiplayerProtocol, parseMultiplayerRequest } from './protocol';

const { invoke, replacement, clientWithBrowserKey } = vi.hoisted(() => {
  const replacement = vi.fn();
  return { invoke: vi.fn(), replacement, clientWithBrowserKey: vi.fn(() => ({ functions: { invoke: replacement } })) };
});
vi.mock('../lib/supabase', () => ({ supabase: { functions: { invoke } }, clientWithBrowserKey }));

afterEach(() => { localStorage.clear(); sessionStorage.clear(); });

it('blocks the observed legacy API and a mismatched schema before sending create', async () => {
  invoke.mockResolvedValueOnce({
    error: { context: new Response(JSON.stringify({ error: 'Missing game session.' }), { status: 401 }) },
  });
  await expect(createMultiplayerGame()).rejects.toMatchObject({ status: 426 });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke.mock.calls[0][1].body).toEqual({ action: 'health' });

  invoke.mockResolvedValueOnce({ data: { apiProtocol: multiplayerProtocol, databaseProtocol: null, ready: false, actions: multiplayerActions } });
  await expect(createMultiplayerGame()).rejects.toMatchObject({ status: 426 });
  invoke.mockResolvedValueOnce({ data: {
    apiProtocol: multiplayerProtocol, databaseProtocol: multiplayerDatabaseProtocol, ready: true,
    actions: multiplayerActions.filter(action => action !== 'resign'),
  } });
  await expect(createMultiplayerGame()).rejects.toMatchObject({ status: 426 });
  expect(invoke.mock.calls.every(([, options]) => options.body.action === 'health')).toBe(true);

  invoke.mockResolvedValueOnce({ data: {
    apiProtocol: multiplayerProtocol, databaseProtocol: multiplayerDatabaseProtocol, ready: true, actions: multiplayerActions,
    browserKey: "sb_publishable_test",
  } });
  await expect(checkMultiplayerProtocol()).resolves.toBeUndefined();
  expect(clientWithBrowserKey).toHaveBeenCalledWith('sb_publishable_test');
  replacement.mockResolvedValueOnce({ data: {
    apiProtocol: multiplayerProtocol, gameId: '10000000-0000-4000-8000-000000000001', token: 'a'.repeat(64), status: 'waiting',
  } });
  await expect(createMultiplayerGame()).resolves.toMatchObject({ status: 'waiting' });
  expect(replacement.mock.calls[0][1].body.action).toBe('create');
  expect(isBrowserApiKey('sb_secret_test')).toBe(false);
  expect(isBrowserApiKey('header.' + btoa('{"role":"service_role"}') + '.signature')).toBe(false);
  expect(parseMultiplayerRequest({ action: 'health', token: 'unused' })).toBeUndefined();
  expect(parseMultiplayerRequest({ action: 'health' })).toEqual({ action: 'health' });
});
