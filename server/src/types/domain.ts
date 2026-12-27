export type Role = 'USER' | 'VOLUNTEER' | 'ADMIN';

export type AccountStatus = 'ACTIVE' | 'SUSPENDED';

export type SosTriggerType =
  | 'ONE_TAP'
  | 'VOICE_COMMAND'
  | 'AI_SCREAM'
  | 'AI_DISTRESS'
  | 'AI_HELP_REQUEST'
  | 'FALL_DETECTED'
  | 'AUTO_ESCALATED';

export type SosStatus =
  | 'TRIGGERED'
  | 'NOTIFIED'
  | 'DISPATCHED'
  | 'ACCEPTED'
  | 'EN_ROUTE'
  | 'ON_SCENE'
  | 'RESOLVED'
  | 'CANCELLED'
  | 'SAFE_CONFIRMED';

export type IncidentStatus =
  | 'OPEN'
  | 'ACKNOWLEDGED'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'FALSE_ALARM'
  | 'CANCELLED';

export type DetectionStatus =
  | 'IDLE'
  | 'MONITORING'
  | 'SUSPECTED'
  | 'CONFIRMED'
  | 'FALSE_ALARM'
  | 'ESCALATED';

export type DetectionEventType =
  | 'SCREAM'
  | 'DISTRESS_SOUND'
  | 'HELP_REQUEST'
  | 'VOICE_COMMAND'
  | 'FALL'
  | 'NORMAL_ACTIVITY';

export type VolunteerServiceType = 'FIRST_AID' | 'TRANSPORT' | 'RESCUE';

export type VolunteerAvailability = 'AVAILABLE' | 'BUSY' | 'OFFLINE';

export type VolunteerVerificationStatus = 'UNSUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';

export type VolunteerDispatchStatus =
  | 'NOTIFIED'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'EN_ROUTE'
  | 'ON_SCENE'
  | 'ASSISTED'
  | 'COMPLETED'
  | 'RELEASED';

export type NotificationChannel = 'PUSH' | 'SMS' | 'EMAIL' | 'IN_APP' | 'WHATSAPP';

export type DeliveryStatus = 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED';

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface AuthUser {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  role: Role;
  status: AccountStatus;
}

export interface Coordinates {
  lat: number;
  lng: number;
  accuracy?: number;
  heading?: number | null;
  speed?: number | null;
}

export interface RiskFactor {
  label: string;
  impact: number; // 0-100 contribution
  description: string;
}

export interface RouteCandidate {
  id: string;
  name: string;
  distanceKm: number;
  etaMinutes: number;
  riskScore: number; // 0-100
  riskLevel: RiskLevel;
  recommended: boolean;
  waypoints: Array<{ lat: number; lng: number }>;
  factors: RiskFactor[];
  recommendations: string[];
}
