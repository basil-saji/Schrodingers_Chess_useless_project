import type { AiBuildIdentity } from './buildIdentity';

export function buildProvenance(): {identity:AiBuildIdentity;branch:string|null;sources:string[];fairySource:{name:string;bytes:Uint8Array}[]};
