export const fairyPresets = {
  baseline:{worlds:3,budgetMs:1800},
  extra:{worlds:3,budgetMs:2500},
  expanded:{worlds:5,budgetMs:2500},
  proportional:{worlds:5,budgetMs:3000},
} as const;

export type FairyPreset=keyof typeof fairyPresets;
export const defaultFairyPreset:FairyPreset='expanded';
export const defaultTacticalVerification=true;
export const fairyPreset=(name?:FairyPreset)=>name&&Object.hasOwn(fairyPresets,name)?fairyPresets[name]:fairyPresets[defaultFairyPreset];
