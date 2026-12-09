import { expect, it, vi } from 'vitest';
import { createSoundPlayer, moveCue } from './gameSound';

it('chooses sound from the committed move and actual special-move metadata', () => {
  const move = { from: { row: 6, col: 4 }, to: { row: 4, col: 4 } };
  expect(moveCue(move, true)).toBe('move');
  expect(moveCue(move, false)).toBe('opponent');
  expect(moveCue({ ...move, capturedPieceId: 'target' }, true)).toBe('capture');
  expect(moveCue({ ...move, isEnPassant: true }, false)).toBe('capture');
  expect(moveCue({ ...move, isCastling: true }, false)).toBe('castle');
  expect(moveCue({ ...move, promotion: 'knight', capturedPieceId: 'target' }, true)).toBe('promotion');
});

it('opens audio on demand, schedules a cue, and mutes queued sounds', () => {
  vi.stubGlobal('Audio', undefined);
  const gain = {
    value: 1,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
  const node = { gain, connect: vi.fn(), disconnect: vi.fn() };
  node.connect.mockReturnValue(node);
  const start = vi.fn();
  const makeOscillator = vi.fn(() => ({
    frequency: { setValueAtTime: vi.fn() },
    connect: () => node,
    disconnect: vi.fn(),
    start,
    stop: vi.fn(),
  }));
  vi.stubGlobal('AudioContext', class {
    currentTime = 1;
    state = 'running';
    destination = {};
    createOscillator = makeOscillator;
    createGain = () => node;
    close = async () => {};
  });
  const sound = createSoundPlayer();
  try {
    sound.play('capture');
    expect(start).not.toHaveBeenCalled();
    sound.unlock();
    sound.play('capture');
    expect(start).toHaveBeenCalledTimes(2);
    sound.setEnabled(false);
    expect(gain.value).toBe(0);
    sound.play('win');
    expect(start).toHaveBeenCalledTimes(2);
    sound.setEnabled(true);
    sound.play('check', .1);
    expect(start.mock.calls[2][0]).toBeGreaterThan(1.1);
  } finally {
    sound.close();
    vi.unstubAllGlobals();
  }
});

it('plays the supplied MP3s and cancels delayed playback when muted', () => {
  const requested: string[] = [];
  const play = vi.fn(async () => {});
  const pause = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal('Audio', class {
    currentTime = 0;
    constructor(url: string) { requested.push(url); }
    play = play;
    pause = pause;
  });
  const sound = createSoundPlayer();
  try {
    sound.play('start');
    sound.play('move');
    sound.play('opponent');
    sound.play('capture');
    sound.play('castle');
    sound.play('check');
    sound.play('promotion');
    sound.play('notify');
    sound.play('illegal');
    sound.play('premove');
    sound.play('lowTime');
    sound.play('win');
    sound.play('draw');
    sound.play('loss');
    expect(requested).toEqual([
      'game-start', 'move-self', 'move-opponent', 'capture', 'castle', 'move-check',
      'promote', 'notify', 'illegal', 'premove', 'tenseconds', 'game-end',
    ].map(file => `https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/${file}.mp3`));
    expect(play).toHaveBeenCalledTimes(14);
    sound.play('check', .1);
    sound.setEnabled(false);
    vi.advanceTimersByTime(100);
    expect(play).toHaveBeenCalledTimes(14);
    expect(pause).toHaveBeenCalledTimes(12);
  } finally {
    sound.close();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
