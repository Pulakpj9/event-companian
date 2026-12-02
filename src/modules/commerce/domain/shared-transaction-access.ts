export type SharedTransactionSide = 'buyer' | 'seller';
export type SharedTransactionAction = 'read' | 'read_financial';

export type TransactionSubject =
  | { readonly kind: 'person'; readonly personId: string }
  | { readonly kind: 'workspace'; readonly workspaceId: string };

export interface SharedTransactionResource {
  readonly transactionId: string;
  readonly sellingWorkspaceId: string;
  readonly purpose: string;
  readonly buyer: TransactionSubject;
}

export interface ParticipantGrant {
  readonly transactionId: string;
  readonly purpose: string;
  readonly side: SharedTransactionSide;
  readonly action: SharedTransactionAction;
  readonly grantee: TransactionSubject;
  readonly status: 'active' | 'revoked';
}

export type SharedTransactionActor =
  | { readonly kind: 'person'; readonly personId: string }
  | {
      readonly kind: 'workspace';
      readonly workspaceId: string;
      readonly membership: 'active' | 'inactive';
      readonly authorizedActions: readonly SharedTransactionAction[];
    };

export interface SharedTransactionRequest {
  readonly side: SharedTransactionSide;
  readonly action: SharedTransactionAction;
}

export type SharedTransactionAccessDenial =
  | 'invalid-descriptor'
  | 'actor-not-participant'
  | 'membership-inactive'
  | 'action-not-authorized'
  | 'grant-absent'
  | 'grant-revoked'
  | 'grant-grantee-mismatch';

export type SharedTransactionAccessDecision =
  | { readonly status: 'allowed' }
  | { readonly status: 'denied'; readonly reason: SharedTransactionAccessDenial };

function sameSubject(a: TransactionSubject, b: TransactionSubject): boolean {
  switch (a.kind) {
    case 'person':
      return b.kind === 'person' && a.personId === b.personId;
    case 'workspace':
      return b.kind === 'workspace' && a.workspaceId === b.workspaceId;
  }
}

function participantFor(resource: SharedTransactionResource, side: SharedTransactionSide): TransactionSubject {
  return side === 'buyer'
    ? resource.buyer
    : { kind: 'workspace', workspaceId: resource.sellingWorkspaceId };
}

function nonEmpty(value: string): boolean {
  return value.trim().length > 0;
}

function validSubject(subject: TransactionSubject): boolean {
  return subject.kind === 'person' ? nonEmpty(subject.personId) : nonEmpty(subject.workspaceId);
}

function validDescriptor(resource: SharedTransactionResource, actor: SharedTransactionActor, request: SharedTransactionRequest): boolean {
  const sides: readonly string[] = ['buyer', 'seller'];
  const actions: readonly string[] = ['read', 'read_financial'];
  if (!sides.includes(request.side) || !actions.includes(request.action)) return false;
  if (!nonEmpty(resource.transactionId) || !nonEmpty(resource.sellingWorkspaceId) || !nonEmpty(resource.purpose)) return false;
  if (!validSubject(resource.buyer)) return false;
  if (actor.kind === 'person') return nonEmpty(actor.personId);
  return nonEmpty(actor.workspaceId);
}

function actorDenial(actor: SharedTransactionActor, participant: TransactionSubject, action: SharedTransactionAction): SharedTransactionAccessDenial | null {
  if (participant.kind === 'person') {
    return actor.kind === 'person' && actor.personId === participant.personId ? null : 'actor-not-participant';
  }
  if (actor.kind !== 'workspace' || actor.workspaceId !== participant.workspaceId) return 'actor-not-participant';
  if (actor.membership !== 'active') return 'membership-inactive';
  if (!actor.authorizedActions.includes(action)) return 'action-not-authorized';
  return null;
}

export function decideSharedTransactionAccess(
  resource: SharedTransactionResource,
  actor: SharedTransactionActor,
  request: SharedTransactionRequest,
  grants: readonly ParticipantGrant[],
): SharedTransactionAccessDecision {
  const deny = (reason: SharedTransactionAccessDenial): SharedTransactionAccessDecision => ({ status: 'denied', reason });
  if (!validDescriptor(resource, actor, request)) return deny('invalid-descriptor');

  const participant = participantFor(resource, request.side);
  const actorProblem = actorDenial(actor, participant, request.action);
  if (actorProblem) return deny(actorProblem);

  const candidates = grants.filter(grant =>
    grant.transactionId === resource.transactionId &&
    grant.purpose === resource.purpose &&
    grant.side === request.side &&
    grant.action === request.action);
  if (candidates.length === 0) return deny('grant-absent');
  const active = candidates.filter(grant => grant.status === 'active');
  if (active.length === 0) return deny('grant-revoked');
  if (!active.some(grant => sameSubject(grant.grantee, participant))) return deny('grant-grantee-mismatch');
  return { status: 'allowed' };
}
