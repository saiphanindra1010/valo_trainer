export interface MapCallout {
  regionName: string;
  superRegionName: string;
  location: { x: number; y: number };
}

export interface MapMeta {
  uuid: string;
  displayName: string;
  /** Decorative loading-screen artwork. Not a top-down map. */
  splash: string;
  /** Top-down minimap used for coordinate overlays. */
  displayIcon: string;
  listViewIcon: string;
  xMultiplier: number;
  yMultiplier: number;
  xScalarToAdd: number;
  yScalarToAdd: number;
  callouts: MapCallout[];
}
