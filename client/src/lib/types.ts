export type Role = 'USER' | 'VOLUNTEER' | 'ADMIN';

export interface UserProfile {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  role: Role;
  status: 'ACTIVE' | 'SUSPENDED';
  medicalNotes: string;
  safetyNotes: string;
  hasCancelPin: boolean;
  permissions: {
    location: boolean;
    microphone: boolean;
    motion: boolean;
    notifications: boolean;
  };
  lastLocation?: {
    lat: number;
    lng: number;
    accuracy: number;
    recordedAt: string;
  } | null;
}

export interface VolunteerSummary {
  verificationStatus: 'UNSUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  availability: 'AVAILABLE' | 'BUSY' | 'OFFLINE';
  serviceTypes: Array<'FIRST_AID' | 'TRANSPORT' | 'RESCUE'>;
  rejectionReason?: string | null;
  rating?: number;
  completedAssists?: number;
}

export interface EmergencyContact {
  id: string;
  name: string;
  relationship: string;
  phone: string;
  email: string;
  priority: number;
  channel: 'PUSH' | 'SMS' | 'EMAIL' | 'IN_APP' | 'WHATSAPP';
  isActive: boolean;
  accessToken: string;
}

export interface RiskZone {
  id: string;
  name: string;
  center_lat: number;
  center_lng: number;
  radius_meters: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH';
  base_score: number;
  lighting_score: number;
  incident_density: number;
  description: string;
}

export interface DestinationPlace {
  id: string;
  name: string;
  address: string;
  category: string;
  lat: number;
  lng: number;
}

export interface RiskFactor {
  label: string;
  impact: number;
  description: string;
}

export interface RouteCandidate {
  id: string;
  name: string;
  distanceKm: number;
  etaMinutes: number;
  riskScore: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  recommended: boolean;
  waypoints: Array<{ lat: number; lng: number }>;
  factors: RiskFactor[];
  recommendations: string[];
}

export interface SosDetail {
  id: string;
  userId: string;
  userName: string;
  userPhone: string;
  userEmail?: string;
  medicalNotes?: string;
  safetyNotes?: string;
  triggerType: string;
  status: string;
  shareToken: string;
  latitude: number;
  longitude: number;
  accuracy: number;
  addressLabel: string;
  note: string;
  voiceTranscript?: string;
  isAutoTriggered: boolean;
  assignedVolunteer: {
    id?: string;
    name: string;
    phone?: string;
    lat?: number | null;
    lng?: number | null;
    lastLocationAt?: string | null;
    serviceTypes: string[];
    rating: number;
  } | null;
  triggeredAt: string;
  acknowledgedAt?: string | null;
  resolvedAt?: string | null;
  cancelledAt?: string | null;
  resolutionReason?: string | null;
  incident?: {
    id: string;
    status: string;
    severity: string;
    summary: string;
    adminNotes: string;
    resolutionSummary: string;
  } | null;
  locationPings: Array<{ id: string; lat: number; lng: number; accuracy: number; source: string; recordedAt: string }>;
  dispatches?: Array<{
    id: string;
    volunteerId: string;
    volunteerName: string;
    volunteerPhone: string;
    volunteerLat?: number;
    volunteerLng?: number;
    serviceTypes: string[];
    status: string;
    distanceKm: number;
    etaMinutes: number;
    declineReason?: string | null;
    notes: string;
  }>;
  deliveries: Array<{
    id: string;
    recipientType: string;
    recipientLabel: string;
    channel: string;
    status: string;
    summary: string;
    sentAt?: string;
    deliveredAt?: string;
  }>;
  aiEvents: Array<{
    id: string;
    eventType: string;
    detectionStatus: string;
    classificationLabel: string;
    confidence: number;
    modelVersion: string;
    features?: Record<string, unknown>;
    isFalseAlarm: boolean;
    createdAt: string;
  }>;
  timeline: Array<{
    id: string;
    actorRole: string;
    eventType: string;
    message: string;
    createdAt: string;
  }>;
}

export interface DetectionResult {
  id: string;
  eventType: string;
  detectionStatus: string;
  classificationLabel: string;
  confidence: number;
  fusionScore?: number;
  thresholdUsed: number;
  algorithmVersion?: string;
  modelVersion: string;
  rationale?: string;
  shouldEscalate: boolean;
  graceCountdownSeconds: number;
  features: Record<string, unknown>;
  isFalseAlarm?: boolean;
  createdAt: string;
}
