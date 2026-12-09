import type { AiBuildIdentity } from './buildIdentity';

export function buildProvenance(): {identity:AiBuildIdentity;branch:string|null;sources:string[]};
