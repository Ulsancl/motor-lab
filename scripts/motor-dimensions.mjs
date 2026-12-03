import { GEOMETRY_SI, COMPONENTS, COIL_LEAD_ROUTES, EXTERNAL_LEADS, coilWindingPoints } from '../src/geometry.js';
import { BEARING_DETAIL, bearingRaceProfile, brushGuideGeometry } from '../src/mechanical-geometry.js';

console.log(JSON.stringify({
  geometry: GEOMETRY_SI,
  partIds: COMPONENTS.map(part => part.id),
  windings: GEOMETRY_SI.coils.map((_, index) => coilWindingPoints(index)),
  coilLeads: COIL_LEAD_ROUTES,
  externalLeads: EXTERNAL_LEADS,
  bearings: BEARING_DETAIL,
  innerRace: bearingRaceProfile('inner'),
  outerRace: bearingRaceProfile('outer'),
  brushGuide: brushGuideGeometry(),
}));
