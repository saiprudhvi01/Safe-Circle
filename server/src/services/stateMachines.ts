import type { IncidentStatus, SosStatus, VolunteerDispatchStatus } from '../types/domain.js';

/**
 * Valid transitions for SOS lifecycle.
 */
export const SOS_TRANSITIONS: Record<SosStatus, SosStatus[]> = {
  TRIGGERED: ['NOTIFIED', 'DISPATCHED', 'ACCEPTED', 'CANCELLED', 'SAFE_CONFIRMED', 'RESOLVED'],
  NOTIFIED: ['DISPATCHED', 'ACCEPTED', 'CANCELLED', 'SAFE_CONFIRMED', 'RESOLVED'],
  DISPATCHED: ['ACCEPTED', 'EN_ROUTE', 'CANCELLED', 'SAFE_CONFIRMED', 'RESOLVED'],
  ACCEPTED: ['EN_ROUTE', 'ON_SCENE', 'CANCELLED', 'SAFE_CONFIRMED', 'RESOLVED'],
  EN_ROUTE: ['ON_SCENE', 'CANCELLED', 'SAFE_CONFIRMED', 'RESOLVED'],
  ON_SCENE: ['RESOLVED', 'SAFE_CONFIRMED', 'CANCELLED'],
  RESOLVED: [],
  CANCELLED: [],
  SAFE_CONFIRMED: [],
};

/**
 * Valid transitions for Volunteer dispatch assignments.
 */
export const DISPATCH_TRANSITIONS: Record<VolunteerDispatchStatus, VolunteerDispatchStatus[]> = {
  NOTIFIED: ['ACCEPTED', 'DECLINED', 'RELEASED'],
  ACCEPTED: ['EN_ROUTE', 'DECLINED', 'RELEASED'],
  DECLINED: [],
  EN_ROUTE: ['ON_SCENE', 'RELEASED'],
  ON_SCENE: ['ASSISTED', 'COMPLETED', 'RELEASED'],
  ASSISTED: ['COMPLETED', 'RELEASED'],
  COMPLETED: [],
  RELEASED: [],
};

/**
 * Valid transitions for Incident resolution lifecycle.
 */
export const INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  OPEN: ['ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'FALSE_ALARM', 'CANCELLED'],
  ACKNOWLEDGED: ['IN_PROGRESS', 'RESOLVED', 'FALSE_ALARM', 'CANCELLED'],
  IN_PROGRESS: ['RESOLVED', 'FALSE_ALARM', 'CANCELLED'],
  RESOLVED: ['IN_PROGRESS'], // Admin override reopen if required
  FALSE_ALARM: ['OPEN', 'IN_PROGRESS'],
  CANCELLED: ['OPEN'],
};

export function canTransitionSos(from: SosStatus, to: SosStatus): boolean {
  if (from === to) return true;
  return SOS_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionDispatch(from: VolunteerDispatchStatus, to: VolunteerDispatchStatus): boolean {
  if (from === to) return true;
  return DISPATCH_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionIncident(from: IncidentStatus, to: IncidentStatus): boolean {
  if (from === to) return true;
  return INCIDENT_TRANSITIONS[from]?.includes(to) ?? false;
}

export const ACTIVE_SOS_STATUSES: SosStatus[] = [
  'TRIGGERED',
  'NOTIFIED',
  'DISPATCHED',
  'ACCEPTED',
  'EN_ROUTE',
  'ON_SCENE',
];

export function isSosActive(status: SosStatus): boolean {
  return ACTIVE_SOS_STATUSES.includes(status);
}

export function mapDispatchToSosStatus(dispatchStatus: VolunteerDispatchStatus): SosStatus | null {
  switch (dispatchStatus) {
    case 'ACCEPTED':
      return 'ACCEPTED';
    case 'EN_ROUTE':
      return 'EN_ROUTE';
    case 'ON_SCENE':
    case 'ASSISTED':
      return 'ON_SCENE';
    case 'COMPLETED':
      return 'RESOLVED';
    default:
      return null;
  }
}

export function mapSosToIncidentStatus(sosStatus: SosStatus): IncidentStatus {
  switch (sosStatus) {
    case 'TRIGGERED':
    case 'NOTIFIED':
      return 'OPEN';
    case 'DISPATCHED':
    case 'ACCEPTED':
      return 'ACKNOWLEDGED';
    case 'EN_ROUTE':
    case 'ON_SCENE':
      return 'IN_PROGRESS';
    case 'RESOLVED':
    case 'SAFE_CONFIRMED':
      return 'RESOLVED';
    case 'CANCELLED':
      return 'CANCELLED';
  }
}
