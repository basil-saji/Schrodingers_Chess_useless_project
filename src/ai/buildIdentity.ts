export type AiBuildIdentity = {
  version: string;
  commit: string;
  workingTree: 'clean' | 'dirty' | 'unknown';
  engine: string;
  worker: string;
};

declare const __SCHRODINGER_BUILD__: AiBuildIdentity | undefined;

export const aiBuildIdentity: AiBuildIdentity = typeof __SCHRODINGER_BUILD__ === 'undefined'
  ? {version:'unknown',commit:'unknown',workingTree:'unknown',engine:'unknown',worker:'unknown'}
  : __SCHRODINGER_BUILD__;
