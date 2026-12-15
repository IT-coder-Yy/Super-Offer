export interface BusinessLink {
  applicationId?: string | null;
  interviewId?: string | null;
  sessionId?: string | null;
}

export interface PracticeOrigin {
  questionVersionId?: string | null;
  reportId?: string | null;
  weaknessIndex?: number | null;
  correctionId?: string | null;
  noteVersionId?: string | null;
}

export type InterviewTarget =
  | { kind: "application"; applicationId: string }
  | { kind: "practice"; origin: PracticeOrigin; applicationId?: string | null }
  | { kind: "report"; reportId: string }
  | { kind: "session"; sessionId: string };
