import { expect, it } from 'vitest';
import {
  decideSharedTransactionAccess,
  type ParticipantGrant,
  type SharedTransactionActor,
  type SharedTransactionResource,
} from '../../src/modules/commerce/domain/shared-transaction-access.js';

const personBuyer: SharedTransactionResource = {
  transactionId: 'txn-1',
  sellingWorkspaceId: 'ws-seller',
  purpose: 'ticket_purchase',
  buyer: { kind: 'person', personId: 'person-1' },
};

const workspaceBuyer: SharedTransactionResource = {
  transactionId: 'txn-2',
  sellingWorkspaceId: 'ws-seller',
  purpose: 'booth_purchase',
  buyer: { kind: 'workspace', workspaceId: 'ws-buyer' },
};

const personActor: SharedTransactionActor = { kind: 'person', personId: 'person-1' };
const buyerWorkspaceActor: SharedTransactionActor = {
  kind: 'workspace', workspaceId: 'ws-buyer', membership: 'active', authorizedActions: ['read', 'read_financial'],
};
const sellerWorkspaceActor: SharedTransactionActor = {
  kind: 'workspace', workspaceId: 'ws-seller', membership: 'active', authorizedActions: ['read', 'read_financial'],
};

const personBuyerReadGrant: ParticipantGrant = {
  transactionId: 'txn-1', purpose: 'ticket_purchase', side: 'buyer', action: 'read',
  grantee: { kind: 'person', personId: 'person-1' }, status: 'active',
};
const sellerReadGrant: ParticipantGrant = {
  transactionId: 'txn-1', purpose: 'ticket_purchase', side: 'seller', action: 'read',
  grantee: { kind: 'workspace', workspaceId: 'ws-seller' }, status: 'active',
};

it('allows the person buyer to read their own transaction', () => {
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read' }, [personBuyerReadGrant]))
    .toEqual({ status: 'allowed' });
});

it('allows both workspace sides when each holds its own grant', () => {
  const grants: ParticipantGrant[] = [
    { ...personBuyerReadGrant, transactionId: 'txn-2', purpose: 'booth_purchase', side: 'buyer', action: 'read',
      grantee: { kind: 'workspace', workspaceId: 'ws-buyer' } },
    { ...sellerReadGrant, transactionId: 'txn-2', purpose: 'booth_purchase' },
  ];
  expect(decideSharedTransactionAccess(workspaceBuyer, buyerWorkspaceActor, { side: 'buyer', action: 'read' }, grants))
    .toEqual({ status: 'allowed' });
  expect(decideSharedTransactionAccess(workspaceBuyer, sellerWorkspaceActor, { side: 'seller', action: 'read' }, grants))
    .toEqual({ status: 'allowed' });
});

it('denies when no grant matches the transaction, purpose, side or action', () => {
  const request = { side: 'buyer', action: 'read' } as const;
  expect(decideSharedTransactionAccess(personBuyer, personActor, request, [])).toEqual({ status: 'denied', reason: 'grant-absent' });
  expect(decideSharedTransactionAccess(personBuyer, personActor, request, [
    { ...personBuyerReadGrant, transactionId: 'txn-other' },
    { ...personBuyerReadGrant, purpose: 'booth_purchase' },
    { ...personBuyerReadGrant, side: 'seller' },
    { ...personBuyerReadGrant, action: 'read_financial' },
  ])).toEqual({ status: 'denied', reason: 'grant-absent' });
});

it('denies a revoked grant even when every other field matches', () => {
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read' }, [
    { ...personBuyerReadGrant, status: 'revoked' },
  ])).toEqual({ status: 'denied', reason: 'grant-revoked' });
});

it('denies a grant whose grantee does not match the current participant', () => {
  const rebound: ParticipantGrant = {
    ...personBuyerReadGrant,
    grantee: { kind: 'person', personId: 'person-2' },
  };
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read' }, [rebound]))
    .toEqual({ status: 'denied', reason: 'grant-grantee-mismatch' });
  const workspaceRebound: ParticipantGrant = {
    ...sellerReadGrant, transactionId: 'txn-2', purpose: 'booth_purchase',
    grantee: { kind: 'workspace', workspaceId: 'ws-other' },
  };
  expect(decideSharedTransactionAccess(workspaceBuyer, sellerWorkspaceActor, { side: 'seller', action: 'read' }, [workspaceRebound]))
    .toEqual({ status: 'denied', reason: 'grant-grantee-mismatch' });
});

it('denies workspace actors without active membership or the requested action authorization', () => {
  const grants: ParticipantGrant[] = [
    { ...personBuyerReadGrant, transactionId: 'txn-2', purpose: 'booth_purchase', side: 'buyer', action: 'read',
      grantee: { kind: 'workspace', workspaceId: 'ws-buyer' } },
  ];
  const request = { side: 'buyer', action: 'read' } as const;
  expect(decideSharedTransactionAccess(workspaceBuyer,
    { ...buyerWorkspaceActor, membership: 'inactive' }, request, grants))
    .toEqual({ status: 'denied', reason: 'membership-inactive' });
  expect(decideSharedTransactionAccess(workspaceBuyer,
    { ...buyerWorkspaceActor, authorizedActions: ['read_financial'] }, request, grants))
    .toEqual({ status: 'denied', reason: 'action-not-authorized' });
});

it('keeps read and read_financial as distinct actions', () => {
  const readGrant = personBuyerReadGrant;
  const financialGrant: ParticipantGrant = { ...personBuyerReadGrant, action: 'read_financial' };
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read_financial' }, [readGrant]))
    .toEqual({ status: 'denied', reason: 'grant-absent' });
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read_financial' }, [financialGrant]))
    .toEqual({ status: 'allowed' });
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'buyer', action: 'read' }, [financialGrant]))
    .toEqual({ status: 'denied', reason: 'grant-absent' });
});

it('isolates buyer and seller sides when both workspaces are identical', () => {
  const sameWorkspace: SharedTransactionResource = {
    transactionId: 'txn-3', sellingWorkspaceId: 'ws-same', purpose: 'sponsorship',
    buyer: { kind: 'workspace', workspaceId: 'ws-same' },
  };
  const actor: SharedTransactionActor = {
    kind: 'workspace', workspaceId: 'ws-same', membership: 'active', authorizedActions: ['read', 'read_financial'],
  };
  const buyerSideGrant: ParticipantGrant = {
    transactionId: 'txn-3', purpose: 'sponsorship', side: 'buyer', action: 'read',
    grantee: { kind: 'workspace', workspaceId: 'ws-same' }, status: 'active',
  };
  expect(decideSharedTransactionAccess(sameWorkspace, actor, { side: 'buyer', action: 'read' }, [buyerSideGrant]))
    .toEqual({ status: 'allowed' });
  expect(decideSharedTransactionAccess(sameWorkspace, actor, { side: 'seller', action: 'read' }, [buyerSideGrant]))
    .toEqual({ status: 'denied', reason: 'grant-absent' });
});

it('denies actors that are not the resource participant', () => {
  const stranger: SharedTransactionActor = { kind: 'person', personId: 'person-9' };
  expect(decideSharedTransactionAccess(personBuyer, stranger, { side: 'buyer', action: 'read' }, [personBuyerReadGrant]))
    .toEqual({ status: 'denied', reason: 'actor-not-participant' });
  expect(decideSharedTransactionAccess(personBuyer, buyerWorkspaceActor, { side: 'buyer', action: 'read' }, [personBuyerReadGrant]))
    .toEqual({ status: 'denied', reason: 'actor-not-participant' });
  expect(decideSharedTransactionAccess(workspaceBuyer, personActor, { side: 'buyer', action: 'read' }, []))
    .toEqual({ status: 'denied', reason: 'actor-not-participant' });
  expect(decideSharedTransactionAccess(personBuyer, sellerWorkspaceActor, { side: 'seller', action: 'read' }, [sellerReadGrant]))
    .toEqual({ status: 'allowed' });
  expect(decideSharedTransactionAccess(personBuyer, personActor, { side: 'seller', action: 'read' }, [sellerReadGrant]))
    .toEqual({ status: 'denied', reason: 'actor-not-participant' });
});

it('denies malformed descriptors instead of matching on empty identifiers', () => {
  const emptyBuyer: SharedTransactionResource = { ...personBuyer, buyer: { kind: 'person', personId: '' } };
  expect(decideSharedTransactionAccess(emptyBuyer, personActor, { side: 'buyer', action: 'read' }, [personBuyerReadGrant]))
    .toEqual({ status: 'denied', reason: 'invalid-descriptor' });
  expect(decideSharedTransactionAccess({ ...personBuyer, transactionId: '  ' }, personActor, { side: 'buyer', action: 'read' }, [personBuyerReadGrant]))
    .toEqual({ status: 'denied', reason: 'invalid-descriptor' });
});
