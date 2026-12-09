import type { AiBuildIdentity } from './buildIdentity';

export function buildProvenance(): {identity:AiBuildIdentity;branch:string|null;sources:string[];stockfishLicense:string;stockfishSource:string;stockfishArchive:Uint8Array;stockfishNetwork:Uint8Array};
