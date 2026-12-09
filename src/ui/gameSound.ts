import type { Move } from '../game/engine';

type Strike = [offset: number, frequency: number, duration: number, volume: number, waveform?: OscillatorType];

const cues = {
  start: [[0, 392, .12, .19], [.10, 587, .18, .18]],
  move: [[0, 405, .053, .26, 'triangle'], [0, 1060, .018, .10]],
  opponent: [[0, 310, .060, .24, 'triangle'], [0, 820, .017, .09]],
  capture: [[0, 208, .087, .31, 'triangle'], [.009, 620, .041, .17, 'triangle']],
  castle: [[0, 375, .053, .24, 'triangle'], [.052, 580, .055, .22, 'triangle']],
  promotion: [[0, 440, .10, .23, 'triangle'], [.065, 659, .13, .18], [.125, 880, .22, .13]],
  check: [[0, 587, .085, .18, 'triangle'], [.064, 494, .13, .16]],
  win: [[0, 523, .15, .19], [.11, 659, .16, .19], [.22, 784, .33, .21]],
  loss: [[0, 440, .15, .19], [.12, 349, .17, .19], [.24, 262, .30, .18]],
  draw: [[0, 392, .14, .18], [.13, 523, .30, .18]],
  notify: [[0, 660, .11, .15]],
  illegal: [[0, 180, .09, .18, 'triangle']],
  premove: [[0, 720, .035, .12]],
  lowTime: [[0, 520, .12, .17], [.14, 520, .12, .17]],
} satisfies Record<string, Strike[]>;

type Cue = keyof typeof cues;
export type PlayCue = (cue: Cue, delay?: number) => void;

const soundFiles: Record<Cue, string> = {
  start: 'game-start', win: 'game-end', loss: 'game-end', draw: 'game-end',
  capture: 'capture', castle: 'castle', premove: 'premove',
  move: 'move-self', opponent: 'move-opponent', check: 'move-check',
  promotion: 'promote', notify: 'notify', illegal: 'illegal', lowTime: 'tenseconds',
};
const soundBase = 'https://images.chesscomfiles.com/chess-themes/sounds/_MP3_/default/';

export function moveCue(move: Move, isOwnMove: boolean): Cue {
  if (move.promotion) return 'promotion';
  if (move.isCastling) return 'castle';
  if (move.capturedPieceId || move.isEnPassant) return 'capture';
  return isOwnMove ? 'move' : 'opponent';
}

export function createSoundPlayer() {
  let context: AudioContext | undefined;
  let master: GainNode | undefined;
  let enabled = true;
  let generation = 0;
  const tracks = new Map<string, HTMLAudioElement>();
  const scheduled = new Set<ReturnType<typeof setTimeout>>();
  const unlock = () => {
    if (!enabled || typeof AudioContext === 'undefined') return;
    try {
      if (!context) {
        context = new AudioContext();
        master = context.createGain();
        master.gain.value = .58;
        master.connect(context.destination);
      }
      if (context.state === 'suspended') void context.resume().catch(() => {});
    } catch {
      // Audio availability must not interrupt the game.
    }
  };
  const fallback: PlayCue = (cue, delay = 0) => {
    if (!enabled || !context || !master) return;
    const audio = context;
    for (const [offset, frequency, duration, volume, waveform] of cues[cue] as Strike[]) {
      const start = audio.currentTime + .005 + delay + offset;
      const oscillator = audio.createOscillator();
      const envelope = audio.createGain();
      oscillator.type = waveform ?? 'sine';
      oscillator.frequency.setValueAtTime(frequency, start);
      envelope.gain.setValueAtTime(.001, start);
      envelope.gain.exponentialRampToValueAtTime(volume, start + .004);
      envelope.gain.exponentialRampToValueAtTime(.001, start + duration);
      oscillator.connect(envelope).connect(master);
      oscillator.onended = () => {
        oscillator.disconnect();
        envelope.disconnect();
      };
      oscillator.start(start);
      oscillator.stop(start + duration + .005);
    }
  };
  const play: PlayCue = (cue, delay = 0) => {
    if (!enabled) return;
    if (typeof Audio === 'undefined') {
      fallback(cue, delay);
      return;
    }
    const playTrack = () => {
      const currentGeneration = generation;
      const file = soundFiles[cue];
      let track = tracks.get(file);
      try {
        if (!track) {
          track = new Audio(`${soundBase}${file}.mp3`);
          tracks.set(file, track);
        }
        if (track.currentTime > 0) track.currentTime = 0;
        void track.play().catch(error => {
          if (generation === currentGeneration && error?.name !== 'AbortError') fallback(cue);
        });
      } catch {
        fallback(cue);
      }
    };
    if (delay <= 0) playTrack();
    else {
      const timer = setTimeout(() => {
        scheduled.delete(timer);
        playTrack();
      }, delay * 1000);
      scheduled.add(timer);
    }
  };
  const stop = () => {
    generation += 1;
    scheduled.forEach(timer => clearTimeout(timer));
    scheduled.clear();
    tracks.forEach(track => track.pause());
  };
  return {
    play,
    unlock,
    setEnabled(value: boolean) {
      enabled = value;
      if (!enabled) stop();
      if (master) master.gain.value = value ? .58 : 0;
    },
    close() {
      stop();
      tracks.clear();
      if (context) void context.close().catch(() => {});
      context = undefined;
      master = undefined;
    },
  };
}
