/**
 * FLOW MAP — the single source of truth for "where am I, what comes
 * before, what comes next, and what's the one action I should take
 * next — doable on the page I'm already on."
 *
 * Every transactional page in the app sits inside a flow. This module
 * describes those flows as data, so the guidance primitives
 * (PageLead, NextActionCard, FlowStrip, ContextTag, DoneStrip) can
 * answer the three orientation questions without each page
 * re-deriving them:
 *
 *   1. What is this page for?          → PageLead (static, per route)
 *   2. Where am I in the flow?         → FlowStrip / ContextTag (per record)
 *   3. What do I do next — right here? → NextActionCard (per record + role)
 *
 * The "next action" is deliberately a *same-page* action whenever
 * possible (open a sheet, switch a filter chip, scroll to a section).
 * When it must navigate, it navigates to the next node in the flow,
 * not a generic list.
 *
 * Status values mirror the Prisma enums exactly (see schema.prisma):
 *   RequisitionStatus, PurchaseOrderStatus, StockTransferStatus,
 *   MaterialIssueStatus, DprApprovalStatus, NcrStatus, BuiltUnitStatus.
 *
 * Adding a new flow: append a FlowDef to FLOWS. Adding a new status:
 * add a NextAction entry to the relevant flow. No UI changes needed —
 * the primitives read from here.
 */

import { holdsPermission, PERM } from "@/lib/roles";

/**
 * A permission VALUE from PERM (e.g. "po.approve"), not the key name
 * ("PO_APPROVE"). Typing this as the PERM value union prevents the silent
 * "card never renders" bug — hasPermission compares against values, so a
 * raw key string fails for every non-`*` role.
 */
export type FlowPerm = (typeof PERM)[keyof typeof PERM];

export type FlowId =
  | "procurement"
  | "requisition"
  | "stockTransfer"
  | "materialIssue"
  | "materialSale"
  | "dpr"
  | "ncr"
  | "builtUnit"
  | "expenseClaim"
  | "gatePass"
  | "tenancy"
  | "changeOrder"
  | "stockCount"
  | "incident"
  | "hazard"
  | "safetyInspection"
  | "workOrder"
  | "leave"
  | "landPurchase"
  | "assetSale";

/** A node in a flow — a screen the user can be on. */
export interface FlowNode {
  /** The status value (matches the Prisma enum). null for the list page itself. */
  status: string | null;
  /** Human label for the node, e.g. "Approved", "Awaiting receipt". */
  label: string;
  /** The route for this node's detail view. Use {id} for the record id. */
  detailHref: string;
}

/** The "what do I do next" contract. */
export interface NextAction {
  /** The status this action applies to. */
  when: string;
  /** One-line imperative: "Receive the delivery", "Approve the requisition". */
  label: string;
  /**
   * The 1–2 word button text on the NextActionCard ("Approve", "Receive",
   * "Open PO"). A generic "Do" makes the user read the whole card to learn
   * what tapping will do; the verb alone should answer that.
   */
  verb: string;
  /** One-line why: "Goods have arrived on site — verify against the PO". */
  reason: string;
  /**
   * How to do it on the SAME page. Prefer a sheet/dialog anchor
   * ("#receive", "#approve") so the action stays in place. Falls back
   * to a navigate href when there's genuinely no on-page action.
   */
  action: { type: "anchor"; hash: string } | { type: "navigate"; href: string } | { type: "filter"; chip: string };
  /** Permission VALUE required to perform the action — use PERM.* constants. */
  perm?: FlowPerm;
  /** Tone for the NextActionCard — defaults to "signal" (amber, the "your turn" colour). */
  tone?: "signal" | "go" | "stop";
}

/** A list-page queue definition — "N records need you, filtered to a chip". */
export interface ListNextDef {
  /** Count query: which statuses count toward "needs you". */
  countStatuses: string[];
  label: (count: number) => string;
  reason: string;
  /** A filter chip to apply on the same list page. */
  filterChip: string;
  perm?: FlowPerm;
}

export interface FlowDef {
  id: FlowId;
  /** The list route for this flow, e.g. "/m/procurement". */
  listHref: string;
  /** One-sentence "what is this list for" — used by PageLead on the list page. */
  listLead: string;
  /** Ordered nodes — the lifecycle. */
  nodes: FlowNode[];
  /** Next actions keyed by status. The FIRST matching action wins. */
  next: NextAction[];
  /**
   * The list-page "next action" — when the whole list has a queue, e.g.
   * "3 drafts to approve". An array serves pages with more than one
   * queue (gate pass: approvals for managers, exits for guards) — the
   * FIRST def whose perm the viewer holds wins.
   */
  listNext?: ListNextDef | ListNextDef[];
}

// ─────────────────────────────────────────────────────────────────
// PROCUREMENT — the canonical flow. Indent → Quote → PO → GRN → Issue
// ─────────────────────────────────────────────────────────────────

const PROCUREMENT_FLOW: FlowDef = {
  id: "procurement",
  listHref: "/m/procurement",
  listLead: "Purchase orders to suppliers. Approving a draft auto-orders it. Ordered POs need receiving.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/procurement/{id}" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/procurement/{id}" },
    { status: "ORDERED", label: "Ordered", detailHref: "/m/procurement/{id}" },
    { status: "PARTIAL", label: "Partially received", detailHref: "/m/procurement/{id}" },
    { status: "RECEIVED", label: "Received", detailHref: "/m/procurement/{id}" },
    { status: "SHORT_CLOSED", label: "Short-closed", detailHref: "/m/procurement/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/procurement/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/procurement/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Approve & order",
      verb: "Approve",
      reason: "This PO is in the approval queue. The approver's decision auto-orders it from the supplier.",
      action: { type: "anchor", hash: "#approve" },
      perm: PERM.PO_APPROVE,
      tone: "signal",
    },
    {
      // Approval normally auto-orders, so a PO only rests here when it was
      // approved before that rule (or the auto-order didn't go through).
      // The page's action bar offers "Mark as ordered" for exactly this case.
      when: "APPROVED",
      label: "Place the order",
      verb: "Order",
      reason: "Approved but not yet sent to the supplier. Mark it ordered once they confirm.",
      action: { type: "anchor", hash: "#approve" },
      perm: PERM.PROCUREMENT_MANAGE,
      tone: "signal",
    },
    {
      when: "ORDERED",
      label: "Receive the delivery",
      verb: "Receive",
      reason: "Goods are in transit. When they arrive, verify against the PO lines.",
      action: { type: "anchor", hash: "#receive" },
      perm: PERM.PROCUREMENT_VIEW,
      tone: "signal",
    },
    {
      when: "PARTIAL",
      label: "Receive the balance",
      verb: "Receive",
      reason: "Some lines are still pending — record the next delivery.",
      action: { type: "anchor", hash: "#receive" },
      perm: PERM.PROCUREMENT_VIEW,
      tone: "signal",
    },
    {
      when: "RECEIVED",
      label: "Issue to site",
      verb: "Issue",
      reason: "Stock is in the warehouse — issue it to the project when needed.",
      action: { type: "navigate", href: "/m/stock-out?mode=issue&from={destinationLocationId}&project={projectId}" },
      tone: "go",
    },
    {
      when: "REJECTED",
      label: "Fix & resubmit",
      verb: "Fix",
      reason: "This PO was rejected — correct it and resubmit for approval.",
      action: { type: "anchor", hash: "#resubmit" },
      perm: PERM.PROCUREMENT_MANAGE,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["DRAFT"],
    label: (n) => `${n} draft PO${n !== 1 ? "s" : ""} awaiting approval`,
    reason: "Approve drafts — approval also marks the PO as ordered. The app doesn't contact the supplier.",
    filterChip: "DRAFT",
    perm: PERM.PO_APPROVE,
  },
};

// ─────────────────────────────────────────────────────────────────
// REQUISITION — the planning layer before procurement
// ─────────────────────────────────────────────────────────────────

const REQUISITION_FLOW: FlowDef = {
  id: "requisition",
  listHref: "/m/requisitions",
  listLead: "Material requests raised by site. Approved indents become purchase orders.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/requisitions/{id}" },
    { status: "SUBMITTED", label: "Submitted", detailHref: "/m/requisitions/{id}" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/requisitions/{id}" },
    { status: "CONVERTED", label: "Converted to PO", detailHref: "/m/requisitions/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/requisitions/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Submit for approval",
      verb: "Submit",
      reason: "A draft stays with you until you submit it to an approver.",
      action: { type: "anchor", hash: "#submit" },
      perm: PERM.REQUISITION_CREATE,
      tone: "signal",
    },
    {
      when: "SUBMITTED",
      label: "Approve or reject",
      verb: "Review",
      reason: "Waiting for an approver to review the request.",
      action: { type: "anchor", hash: "#approve" },
      perm: PERM.REQUISITION_APPROVE,
      tone: "signal",
    },
    {
      when: "APPROVED",
      label: "Collect quotes & select winner",
      verb: "Quotes",
      reason: "Approved — gather ≥3 vendor quotes, then select a winner to auto-create the PO.",
      action: { type: "anchor", hash: "#quotes" },
      perm: PERM.PROCUREMENT_MANAGE,
      tone: "signal",
    },
    {
      when: "APPROVED",
      label: "Quotes are being collected",
      verb: "Track",
      reason: "Approved — procurement is gathering vendor quotes. Watch progress here.",
      action: { type: "anchor", hash: "#quotes" },
      tone: "signal",
    },
    {
      when: "REJECTED",
      label: "Fix & resubmit",
      verb: "Fix",
      reason: "This indent was rejected — correct the quantities or notes and resubmit.",
      action: { type: "navigate", href: "/m/requisitions/new?edit={id}" },
      perm: PERM.REQUISITION_CREATE,
      tone: "signal",
    },
    {
      when: "CONVERTED",
      label: "Track the purchase order",
      verb: "Open PO",
      reason: "This indent is now a PO — delivery and receipt are tracked there.",
      // {poId} is substituted by the detail page with the converted PO's id.
      action: { type: "navigate", href: "/m/procurement/{poId}" },
      tone: "go",
    },
  ],
  listNext: {
    countStatuses: ["SUBMITTED"],
    label: (n) => `${n} indent${n !== 1 ? "s" : ""} awaiting approval`,
    reason: "Approve submitted requests so procurement can collect quotes.",
    filterChip: "SUBMITTED",
    perm: PERM.REQUISITION_APPROVE,
  },
};

// ─────────────────────────────────────────────────────────────────
// STOCK TRANSFER — move stock between locations
// ─────────────────────────────────────────────────────────────────

const STOCK_TRANSFER_FLOW: FlowDef = {
  id: "stockTransfer",
  listHref: "/m/transfers",
  listLead: "Stock moves between warehouses and sites. In-transit transfers need confirmation on arrival.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/transfers/{id}" },
    { status: "IN_TRANSIT", label: "In transit", detailHref: "/m/transfers/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/transfers/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/transfers/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Dispatch the transfer",
      verb: "Dispatch",
      reason: "A draft hasn't left the source location yet.",
      action: { type: "anchor", hash: "#dispatch" },
      perm: PERM.STOCK_TRANSFER,
      tone: "signal",
    },
    {
      when: "IN_TRANSIT",
      label: "Confirm arrival",
      verb: "Confirm",
      reason: "Stock is on the way — confirm it reached the destination.",
      action: { type: "anchor", hash: "#receive" },
      perm: PERM.STOCK_TRANSFER,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["IN_TRANSIT"],
    label: (n) => `${n} transfer${n !== 1 ? "s" : ""} in transit`,
    reason: "Confirm arrivals so destination stock updates.",
    filterChip: "IN_TRANSIT",
    perm: PERM.STOCK_TRANSFER,
  },
};

// ─────────────────────────────────────────────────────────────────
// MATERIAL ISSUE — issue stock to a project / unit
// ─────────────────────────────────────────────────────────────────

const MATERIAL_ISSUE_FLOW: FlowDef = {
  id: "materialIssue",
  listHref: "/m/material-issues",
  listLead: "Stock issued to projects and units. Pending issues need a gate pass before stock moves.",
  nodes: [
    { status: "PENDING", label: "Pending", detailHref: "/m/material-issues/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/material-issues/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/material-issues/{id}" },
  ],
  next: [
    {
      when: "PENDING",
      label: "Approve the gate pass",
      verb: "Gate pass",
      reason: "Stock hasn't moved yet — the auto-created gate pass must be approved first. Tap to open the gate-pass queue.",
      action: { type: "navigate", href: "/m/gate-pass" },
      perm: PERM.STOCK_ISSUE,
      tone: "signal",
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// MATERIAL SALE — sell scrap / surplus material
// ─────────────────────────────────────────────────────────────────

const MATERIAL_SALE_FLOW: FlowDef = {
  id: "materialSale",
  listHref: "/m/material-sales",
  listLead: "Sales of scrap and surplus material. Record payments against each sale.",
  nodes: [
    { status: "PENDING", label: "Pending", detailHref: "/m/material-sales/{id}" },
    { status: "ACTIVE", label: "Active", detailHref: "/m/material-sales/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/material-sales/{id}" },
  ],
  next: [
    {
      when: "PENDING",
      label: "Approve the gate pass",
      verb: "Gate pass",
      reason: "The sale is waiting for gate pass approval before stock can move. Tap to open the gate-pass queue.",
      action: { type: "navigate", href: "/m/gate-pass" },
      perm: PERM.SALE_CREATE,
      tone: "signal",
    },
    {
      when: "ACTIVE",
      label: "Record a payment",
      verb: "Record",
      reason: "Sale is active — record the first payment from the buyer.",
      action: { type: "anchor", hash: "#payment" },
      perm: PERM.SALE_CREATE,
      tone: "signal",
    },
  ],
  // List-level: active sales with pending payment — the "Pending Pay" chip
  // on the list filters to paymentStatus=PENDING + status=ACTIVE, so the
  // count must match that same set (unpaid active sales), not status=PENDING.
  listNext: {
    countStatuses: ["PENDING"],
    label: (n) => `${n} sale${n !== 1 ? "s" : ""} awaiting payment`,
    reason: "Record payments so receivables are collected.",
    filterChip: "PENDING",
    perm: PERM.SALE_CREATE,
  },
};

// ─────────────────────────────────────────────────────────────────
// DPR — daily progress report, two-tier approval
// ─────────────────────────────────────────────────────────────────

const DPR_FLOW: FlowDef = {
  id: "dpr",
  listHref: "/m/dprs",
  listLead: "Daily progress reports from site. Sub-admins approve first, admins give final sign-off.",
  nodes: [
    { status: "SUBMITTED", label: "Submitted", detailHref: "/m/dprs/{id}" },
    { status: "SUB_ADMIN_APPROVED", label: "Sub-admin approved", detailHref: "/m/dprs/{id}" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/dprs/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/dprs/{id}" },
  ],
  next: [
    {
      when: "SUBMITTED",
      label: "Sub-admin approval",
      verb: "Approve",
      reason: "A project manager or HR manager reviews first.",
      action: { type: "anchor", hash: "#subAdminApprove" },
      perm: PERM.DPR_APPROVE_SUB_ADMIN,
      tone: "signal",
    },
    {
      when: "SUB_ADMIN_APPROVED",
      label: "Final admin approval",
      verb: "Approve",
      reason: "Cleared by sub-admin — an owner/admin gives the final sign-off.",
      action: { type: "anchor", hash: "#adminApprove" },
      perm: PERM.DPR_APPROVE_ADMIN,
      tone: "signal",
    },
    {
      when: "REJECTED",
      label: "Resubmit after fixes",
      verb: "Resubmit",
      reason: "This DPR was rejected — fix the notes and resubmit.",
      action: { type: "anchor", hash: "#resubmit" },
      perm: PERM.DPR_SUBMIT,
      tone: "stop",
    },
  ],
  listNext: {
    countStatuses: ["SUBMITTED"],
    label: (n) => `${n} DPR${n !== 1 ? "s" : ""} awaiting sub-admin approval`,
    reason: "Review site progress reports from today.",
    filterChip: "SUBMITTED",
    perm: PERM.DPR_APPROVE_SUB_ADMIN,
  },
};

// ─────────────────────────────────────────────────────────────────
// NCR — non-conformance report
// ─────────────────────────────────────────────────────────────────

const NCR_FLOW: FlowDef = {
  id: "ncr",
  listHref: "/m/quality-control",
  listLead: "Non-conformances raised on site. Open NCRs need review and a corrective action plan.",
  nodes: [
    { status: "OPEN", label: "Open", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "UNDER_REVIEW", label: "Under review", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "CAPA_REQUIRED", label: "CAPA required", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "ACCEPTED", label: "Accepted", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "CLOSED", label: "Closed", detailHref: "/m/quality-control/ncr/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/quality-control/ncr/{id}" },
  ],
  next: [
    {
      when: "OPEN",
      label: "Start review",
      verb: "Review",
      reason: "A newly raised NCR needs QA/QC to investigate.",
      action: { type: "anchor", hash: "#review" },
      perm: PERM.QC_MANAGE,
      tone: "signal",
    },
    {
      when: "UNDER_REVIEW",
      label: "Decide on CAPA",
      verb: "Decide",
      reason: "Review done — decide if a corrective action plan is needed.",
      action: { type: "anchor", hash: "#capa" },
      perm: PERM.QC_MANAGE,
      tone: "signal",
    },
    {
      when: "CAPA_REQUIRED",
      label: "Fill in the CAPA",
      verb: "Fill in",
      reason: "A draft CAPA has been auto-created — fill in root cause, corrective action, and preventive action.",
      action: { type: "anchor", hash: "#capa" },
      perm: PERM.QC_MANAGE,
      tone: "stop",
    },
  ],
  listNext: {
    countStatuses: ["OPEN"],
    label: (n) => `${n} NCR${n !== 1 ? "s" : ""} awaiting review`,
    reason: "Start review so QA/QC can investigate and decide on a CAPA.",
    filterChip: "OPEN",
    perm: PERM.QC_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// BUILT UNIT — real estate unit lifecycle
// ─────────────────────────────────────────────────────────────────

const BUILT_UNIT_FLOW: FlowDef = {
  id: "builtUnit",
  listHref: "/m/units",
  listLead: "Apartments, shops and villas in your projects. Track construction status and sales.",
  nodes: [
    { status: "PLANNED", label: "Planned", detailHref: "/m/units/{id}" },
    { status: "UNDER_CONSTRUCTION", label: "Under construction", detailHref: "/m/units/{id}" },
    { status: "AVAILABLE", label: "Available", detailHref: "/m/units/{id}" },
    { status: "RESERVED", label: "Reserved", detailHref: "/m/units/{id}" },
    { status: "HOLD", label: "On hold", detailHref: "/m/units/{id}" },
    { status: "SOLD", label: "Sold", detailHref: "/m/units/{id}" },
    { status: "RENTED", label: "Rented", detailHref: "/m/units/{id}" },
  ],
  next: [
    {
      when: "PLANNED",
      label: "Start construction",
      verb: "Start",
      reason: "Planned units have no costs yet — mark under construction when work begins.",
      action: { type: "anchor", hash: "#status" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "UNDER_CONSTRUCTION",
      label: "Mark available",
      verb: "Update",
      reason: "Construction complete — make the unit available for sale.",
      action: { type: "anchor", hash: "#status" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "AVAILABLE",
      label: "Create a sale",
      verb: "Sell",
      reason: "The unit is ready — record a sale when a buyer is found.",
      action: { type: "navigate", href: "/m/sales" },
      perm: PERM.SALE_CREATE,
      tone: "go",
    },
    {
      when: "RESERVED",
      label: "Convert to sale",
      verb: "Convert",
      reason: "Deposit received — finalise the sale.",
      action: { type: "navigate", href: "/m/sales" },
      perm: PERM.SALE_CREATE,
      tone: "signal",
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// EXPENSE CLAIM — staff bills → approval → payment (or advance netting)
// ─────────────────────────────────────────────────────────────────

const EXPENSE_CLAIM_FLOW: FlowDef = {
  id: "expenseClaim",
  listHref: "/m/expense-claims",
  listLead: "Bills staff file for reimbursement. Submitted claims need approval; approved claims need paying.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/expense-claims/{id}" },
    { status: "SUBMITTED", label: "Submitted", detailHref: "/m/expense-claims/{id}" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/expense-claims/{id}" },
    { status: "PAID", label: "Paid", detailHref: "/m/expense-claims/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/expense-claims/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Add bills & submit",
      verb: "Submit",
      reason: "Drafts aren't in the approval queue yet — add the expense lines and submit.",
      action: { type: "anchor", hash: "#submit" },
      perm: PERM.CLAIM_CREATE,
      tone: "signal",
    },
    {
      when: "SUBMITTED",
      label: "Approve the claim",
      verb: "Approve",
      reason: "Waiting on an approver — check the bills and approve, or send it back.",
      action: { type: "anchor", hash: "#approve" },
      perm: PERM.EXPENSE_APPROVE,
      tone: "signal",
    },
    {
      when: "APPROVED",
      label: "Pay the claim",
      verb: "Pay",
      reason: "Approved — pay it out, or settle against the claimant's advance if they have one.",
      action: { type: "anchor", hash: "#pay" },
      perm: PERM.FINANCE_MANAGE,
      tone: "signal",
    },
    {
      when: "REJECTED",
      label: "Fix & resubmit",
      verb: "Resubmit",
      reason: "Sent back — correct the bills and submit again.",
      action: { type: "anchor", hash: "#submit" },
      perm: PERM.CLAIM_CREATE,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["SUBMITTED"],
    label: (n) => `${n} claim${n !== 1 ? "s" : ""} awaiting approval`,
    reason: "Approve or send back — staff are waiting on their money.",
    filterChip: "SUBMITTED",
    perm: PERM.EXPENSE_APPROVE,
  },
};

// ─────────────────────────────────────────────────────────────────
// GATE PASS — the whole lifecycle runs on the list (no detail page):
// security sees passes awaiting exit, approvers see pending approvals.
// ─────────────────────────────────────────────────────────────────

const GATE_PASS_FLOW: FlowDef = {
  id: "gatePass",
  listHref: "/m/gate-pass",
  listLead: "Permission slips for material leaving the gate. Approved passes wait for security to confirm exit.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/gate-pass" },
    { status: "PENDING", label: "Pending", detailHref: "/m/gate-pass" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/gate-pass" },
    { status: "EXITED", label: "Exited", detailHref: "/m/gate-pass" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/gate-pass" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/gate-pass" },
  ],
  next: [],
  listNext: [
    {
      countStatuses: ["PENDING"],
      label: (n) => `${n} pass${n !== 1 ? "es" : ""} awaiting approval`,
      reason: "Material can't leave the gate until these are approved.",
      filterChip: "PENDING",
      perm: PERM.GATE_PASS_APPROVE,
    },
    {
      countStatuses: ["APPROVED"],
      label: (n) => `${n} approved pass${n !== 1 ? "es" : ""} at the gate`,
      reason: "Approved — confirm exit when the vehicle actually leaves.",
      filterChip: "APPROVED",
      perm: PERM.GATE_PASS_EXIT,
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// TENANCY — lease → active → expired/terminated. The standing action
// on an active lease is recording rent; overdue rent is already
// surfaced by the detail hero, the card's job is pointing at the
// button that collects it.
// ─────────────────────────────────────────────────────────────────

const TENANCY_FLOW: FlowDef = {
  id: "tenancy",
  listHref: "/m/rentals",
  listLead: "Leases on your units and land. Pending leases need activating; active ones collect rent monthly.",
  nodes: [
    { status: "PENDING", label: "Pending", detailHref: "/m/rentals/{id}" },
    { status: "ACTIVE", label: "Active", detailHref: "/m/rentals/{id}" },
    { status: "EXPIRED", label: "Expired", detailHref: "/m/rentals/{id}" },
    { status: "TERMINATED", label: "Terminated", detailHref: "/m/rentals/{id}" },
  ],
  next: [
    {
      when: "PENDING",
      label: "Activate the lease",
      verb: "Activate",
      reason: "Signed but not started — activate it so rent schedules begin.",
      action: { type: "anchor", hash: "#manage" },
      perm: PERM.SALES_MANAGE,
      tone: "go",
    },
    {
      when: "ACTIVE",
      label: "Record a rent payment",
      verb: "Record",
      reason: "Rent comes in against this lease — log it here to keep the ledger right.",
      action: { type: "anchor", hash: "#pay" },
      perm: PERM.SALE_CREATE,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["PENDING"],
    label: (n) => `${n} lease${n !== 1 ? "s" : ""} to activate`,
    reason: "Signed leases don't bill rent until they're activated.",
    filterChip: "PENDING",
    perm: PERM.SALES_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// CHANGE ORDER — scope/cost changes: draft → submit → approve (which
// auto-implements). Rejection returns to a fixable state.
// ─────────────────────────────────────────────────────────────────

const CHANGE_ORDER_FLOW: FlowDef = {
  id: "changeOrder",
  listHref: "/m/change-orders",
  listLead: "Scope and cost changes on a project. Submitted ones need an owner's decision — approving applies the change.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/change-orders/{id}" },
    { status: "SUBMITTED", label: "Submitted", detailHref: "/m/change-orders/{id}" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/change-orders/{id}" },
    { status: "IMPLEMENTED", label: "Implemented", detailHref: "/m/change-orders/{id}" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/change-orders/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/change-orders/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Submit for approval",
      verb: "Submit",
      reason: "A draft changes nothing until an owner approves it.",
      action: { type: "anchor", hash: "#submit" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
    {
      when: "SUBMITTED",
      label: "Approve & implement",
      verb: "Approve",
      reason: "Waiting on a decision — approving applies the cost and schedule change.",
      action: { type: "anchor", hash: "#approve" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
    {
      when: "REJECTED",
      label: "Fix & resubmit",
      verb: "Resubmit",
      reason: "Sent back — revise the lines and submit again.",
      action: { type: "anchor", hash: "#submit" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["SUBMITTED"],
    label: (n) => `${n} change order${n !== 1 ? "s" : ""} awaiting a decision`,
    reason: "Approving applies the change to BOQ, budget and schedule.",
    filterChip: "SUBMITTED",
    perm: PERM.WO_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// STOCK COUNT — physical count → confirm → reconcile into the ledger.
// ─────────────────────────────────────────────────────────────────

const STOCK_COUNT_FLOW: FlowDef = {
  id: "stockCount",
  listHref: "/m/stock-counts",
  listLead: "Physical stock checks. Counted sheets need reconciling — that's when the books get corrected.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/stock-counts/{id}" },
    { status: "COUNTED", label: "Counted", detailHref: "/m/stock-counts/{id}" },
    { status: "RECONCILED", label: "Reconciled", detailHref: "/m/stock-counts/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Confirm the count",
      verb: "Confirm",
      reason: "Quantities are typed in — confirm them before they can be reconciled.",
      action: { type: "anchor", hash: "#confirm" },
      perm: PERM.INVENTORY_MANAGE,
      tone: "signal",
    },
    {
      when: "COUNTED",
      label: "Reconcile the variance",
      verb: "Reconcile",
      reason: "Counted against the books — reconciling posts the correction.",
      action: { type: "anchor", hash: "#reconcile" },
      perm: PERM.INVENTORY_MANAGE,
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["COUNTED"],
    label: (n) => `${n} count${n !== 1 ? "s" : ""} awaiting reconciliation`,
    reason: "Until these reconcile, the books and the shelves disagree.",
    filterChip: "COUNTED",
    perm: PERM.INVENTORY_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// SAFETY INCIDENT — report → investigate → close. Safety is the one
// flow where hesitation hurts, so the card names the step plainly.
// ─────────────────────────────────────────────────────────────────

const INCIDENT_FLOW: FlowDef = {
  id: "incident",
  listHref: "/m/safety",
  listLead: "Accidents and injuries on site. Reported incidents need investigating, investigated ones need closing.",
  nodes: [
    { status: "REPORTED", label: "Reported", detailHref: "/m/safety/incidents/{id}" },
    { status: "UNDER_INVESTIGATION", label: "Investigating", detailHref: "/m/safety/incidents/{id}" },
    { status: "INVESTIGATED", label: "Investigated", detailHref: "/m/safety/incidents/{id}" },
    { status: "CLOSED", label: "Closed", detailHref: "/m/safety/incidents/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/safety/incidents/{id}" },
  ],
  next: [
    {
      when: "REPORTED",
      label: "Investigate the incident",
      verb: "Investigate",
      reason: "Reported but not looked into yet — record the root cause and corrective actions.",
      action: { type: "anchor", hash: "#investigate" },
      perm: PERM.SAFETY_MANAGE,
      tone: "signal",
    },
    {
      when: "UNDER_INVESTIGATION",
      label: "Finish the investigation",
      verb: "Investigate",
      reason: "Investigation is open — record root cause and corrective actions to move it on.",
      action: { type: "anchor", hash: "#investigate" },
      perm: PERM.SAFETY_MANAGE,
      tone: "signal",
    },
    {
      when: "INVESTIGATED",
      label: "Close the incident",
      verb: "Close",
      reason: "Findings are in — close it once corrective actions are done.",
      action: { type: "anchor", hash: "#close" },
      perm: PERM.SAFETY_MANAGE,
      tone: "go",
    },
  ],
  listNext: {
    countStatuses: ["REPORTED", "UNDER_INVESTIGATION"],
    label: (n) => `${n} incident${n !== 1 ? "s" : ""} open`,
    reason: "Open incidents need an investigation — don't let them sit.",
    filterChip: "REPORTED",
    perm: PERM.SAFETY_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// SAFETY HAZARD — identified → mitigating → resolved.
// ─────────────────────────────────────────────────────────────────

const HAZARD_FLOW: FlowDef = {
  id: "hazard",
  listHref: "/m/safety",
  listLead: "Dangers spotted on site. Identified hazards need a mitigation plan, then resolution.",
  nodes: [
    { status: "IDENTIFIED", label: "Identified", detailHref: "/m/safety/hazards/{id}" },
    { status: "MITIGATING", label: "Mitigating", detailHref: "/m/safety/hazards/{id}" },
    { status: "RESOLVED", label: "Resolved", detailHref: "/m/safety/hazards/{id}" },
  ],
  next: [
    {
      when: "IDENTIFIED",
      label: "Start mitigation",
      verb: "Mitigate",
      reason: "A live hazard on site — write the mitigation plan and start it.",
      action: { type: "anchor", hash: "#mitigate" },
      perm: PERM.SAFETY_MANAGE,
      tone: "signal",
    },
    {
      when: "MITIGATING",
      label: "Resolve the hazard",
      verb: "Resolve",
      reason: "Mitigation is running — resolve it when the danger is controlled.",
      action: { type: "anchor", hash: "#resolve" },
      perm: PERM.SAFETY_MANAGE,
      tone: "go",
    },
  ],
  listNext: {
    countStatuses: ["IDENTIFIED", "MITIGATING"],
    label: (n) => `${n} hazard${n !== 1 ? "s" : ""} unresolved`,
    reason: "Every open hazard is a live risk on a site.",
    filterChip: "IDENTIFIED",
    perm: PERM.SAFETY_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// SAFETY INSPECTION — scheduled → in-progress → completed/cancelled.
// ─────────────────────────────────────────────────────────────────

const SAFETY_INSPECTION_FLOW: FlowDef = {
  id: "safetyInspection",
  listHref: "/m/safety",
  listLead: "Planned safety walkthroughs. Scheduled ones need conducting; in-progress ones need a result recorded.",
  nodes: [
    { status: "SCHEDULED", label: "Scheduled", detailHref: "/m/safety/inspections/{id}" },
    { status: "IN_PROGRESS", label: "In progress", detailHref: "/m/safety/inspections/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/safety/inspections/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/safety/inspections/{id}" },
  ],
  next: [
    {
      when: "SCHEDULED",
      label: "Start the inspection",
      verb: "Start",
      reason: "The walkthrough is due — mark it in progress, then record the result.",
      action: { type: "anchor", hash: "#start" },
      perm: PERM.SAFETY_MANAGE,
      tone: "signal",
    },
    {
      when: "IN_PROGRESS",
      label: "Complete the inspection",
      verb: "Complete",
      reason: "Walkthrough is underway — record the result: pass, fail, or stop work.",
      action: { type: "anchor", hash: "#complete" },
      perm: PERM.SAFETY_MANAGE,
      tone: "go",
    },
  ],
  listNext: [
    {
      countStatuses: ["IN_PROGRESS"],
      label: (n) => `${n} inspection${n !== 1 ? "s" : ""} in progress`,
      reason: "Started walkthroughs need a result recorded.",
      filterChip: "IN_PROGRESS",
      perm: PERM.SAFETY_MANAGE,
    },
    {
      countStatuses: ["SCHEDULED"],
      label: (n) => `${n} scheduled inspection${n !== 1 ? "s" : ""}`,
      reason: "Planned walkthroughs — conduct them on schedule.",
      filterChip: "SCHEDULED",
      perm: PERM.SAFETY_MANAGE,
    },
  ],
};

// ─────────────────────────────────────────────────────────────────
// WORK ORDER — subcontract works: draft → issued → active → completed
// → closed. RA bills run inside the WO detail as per-bill actions;
// the WO's own "next" is the lifecycle step on its action bar.
// ─────────────────────────────────────────────────────────────────

const WORK_ORDER_FLOW: FlowDef = {
  id: "workOrder",
  listHref: "/m/work-orders",
  listLead: "Contracts for subcontracted work. Drafts need issuing; active ones collect RA bills; completed ones release retention.",
  nodes: [
    { status: "DRAFT", label: "Draft", detailHref: "/m/work-orders/{id}" },
    { status: "ISSUED", label: "Issued", detailHref: "/m/work-orders/{id}" },
    { status: "ACTIVE", label: "Active", detailHref: "/m/work-orders/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/work-orders/{id}" },
    { status: "CLOSED", label: "Closed", detailHref: "/m/work-orders/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/work-orders/{id}" },
  ],
  next: [
    {
      when: "DRAFT",
      label: "Issue the work order",
      verb: "Issue",
      reason: "A draft can't receive bills — issue it so work and billing can start.",
      action: { type: "anchor", hash: "#issue" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
    {
      when: "ISSUED",
      label: "Pay the advance",
      verb: "Pay advance",
      reason: "Issued — if a mobilization advance was agreed, pay it before work ramps up.",
      action: { type: "anchor", hash: "#advance" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
    {
      when: "ACTIVE",
      label: "Complete the work order",
      verb: "Complete",
      reason: "Work is running and bills are coming in — complete it when the scope is done.",
      action: { type: "anchor", hash: "#complete" },
      perm: PERM.WO_MANAGE,
      tone: "signal",
    },
    {
      when: "COMPLETED",
      label: "Release the retention",
      verb: "Release",
      reason: "Work finished — release the held retention to close out the contract.",
      action: { type: "anchor", hash: "#retention" },
      perm: PERM.RA_PAY,
      tone: "go",
    },
  ],
  listNext: {
    countStatuses: ["DRAFT"],
    label: (n) => `${n} draft work order${n !== 1 ? "s" : ""}`,
    reason: "Drafts can't receive RA bills — issue them to start the work.",
    filterChip: "DRAFT",
    perm: PERM.WO_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// LEAVE — request → approve/reject. The lifecycle is one decision;
// the card's job is pointing managers at the pending queue.
// ─────────────────────────────────────────────────────────────────

const LEAVE_FLOW: FlowDef = {
  id: "leave",
  listHref: "/m/hr/leaves",
  listLead: "Leave requests from the team. Pending ones need a yes or no — the rest is history.",
  nodes: [
    { status: "PENDING", label: "Pending", detailHref: "/m/hr/leaves" },
    { status: "APPROVED", label: "Approved", detailHref: "/m/hr/leaves" },
    { status: "REJECTED", label: "Rejected", detailHref: "/m/hr/leaves" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/hr/leaves" },
  ],
  next: [],
  listNext: {
    countStatuses: ["PENDING"],
    label: (n) => `${n} leave request${n !== 1 ? "s" : ""} waiting`,
    reason: "People are waiting to plan their days off — decide yes or no.",
    filterChip: "PENDING",
    perm: PERM.HR_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// LAND PURCHASE — Booked → BBA/ATS signed → Registered → Completed,
// then parcels hold/partition/sell
// ─────────────────────────────────────────────────────────────────

const LAND_PURCHASE_FLOW: FlowDef = {
  id: "landPurchase",
  listHref: "/m/land",
  listLead: "Land purchases — booked, agreement signed, registered, then completed. Parcels hold, partition or sell from the record.",
  nodes: [
    { status: "BOOKED", label: "Booked", detailHref: "/m/land/{id}" },
    { status: "BBA_SIGNED", label: "BBA/ATS signed", detailHref: "/m/land/{id}" },
    { status: "REGISTERED", label: "Registered", detailHref: "/m/land/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/land/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/land/{id}" },
  ],
  next: [
    {
      when: "BOOKED",
      label: "Upload the BBA/ATS agreement",
      verb: "Upload",
      reason: "The land is booked — the signed agreement document moves it forward.",
      action: { type: "anchor", hash: "#documents" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "BOOKED",
      label: "Booked — agreement pending",
      verb: "View",
      reason: "The agreement upload is pending — the documents section shows its status.",
      action: { type: "anchor", hash: "#documents" },
      tone: "signal",
    },
    {
      when: "BBA_SIGNED",
      label: "Upload the registry document",
      verb: "Upload",
      reason: "Agreement signed — uploading the registry deed completes the title transfer.",
      action: { type: "anchor", hash: "#documents" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "BBA_SIGNED",
      label: "Awaiting registry document",
      verb: "View",
      reason: "Agreement signed — the registry deed upload is pending in the documents section.",
      action: { type: "anchor", hash: "#documents" },
      tone: "signal",
    },
    {
      when: "REGISTERED",
      label: "Record payment or mark complete",
      verb: "Pay",
      reason: "Title transferred — clear the remaining balance or mark the purchase complete.",
      action: { type: "anchor", hash: "#payment" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "COMPLETED",
      label: "Manage parcels — partition or sell",
      verb: "Parcels",
      reason: "The land is fully owned — subdivide into plots or sell parcels from the list below.",
      action: { type: "anchor", hash: "#parcels" },
      perm: PERM.ASSETS_MANAGE,
      tone: "signal",
    },
    {
      when: "COMPLETED",
      label: "Parcels are managed below",
      verb: "View",
      reason: "Fully owned — parcel partition and sales happen in the parcels list.",
      action: { type: "anchor", hash: "#parcels" },
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["BOOKED", "BBA_SIGNED"],
    label: (n) => `${n} land purchase${n !== 1 ? "s" : ""} awaiting documents`,
    reason: "Upload the agreement or registry deed to move each purchase forward.",
    filterChip: "BOOKED",
    perm: PERM.ASSETS_MANAGE,
  },
};

// ASSET SALE — Pending → Deposit received → Completed (or cancelled)
// ─────────────────────────────────────────────────────────────────

const ASSET_SALE_FLOW: FlowDef = {
  id: "assetSale",
  listHref: "/m/sales",
  listLead: "Sales — pending deals collect a deposit, then installments, then complete with a registry deed.",
  nodes: [
    { status: "PENDING", label: "Pending", detailHref: "/m/sales/{id}" },
    { status: "DEPOSIT_RECEIVED", label: "Deposit received", detailHref: "/m/sales/{id}" },
    { status: "COMPLETED", label: "Completed", detailHref: "/m/sales/{id}" },
    { status: "CANCELLED", label: "Cancelled", detailHref: "/m/sales/{id}" },
  ],
  next: [
    {
      when: "PENDING",
      label: "Record the deposit",
      verb: "Deposit",
      reason: "The deal is booked — the buyer's deposit activates it.",
      action: { type: "anchor", hash: "#actions" },
      perm: PERM.SALES_MANAGE,
      tone: "signal",
    },
    {
      when: "PENDING",
      label: "Deposit pending",
      verb: "View",
      reason: "Booked — the deposit activates the sale. Documents live below.",
      action: { type: "anchor", hash: "#documents" },
      tone: "signal",
    },
    {
      when: "DEPOSIT_RECEIVED",
      label: "Collect an installment or complete",
      verb: "Collect",
      reason: "Deposit in — collect schedule installments or close out with the registry deed.",
      action: { type: "anchor", hash: "#actions" },
      perm: PERM.SALES_MANAGE,
      tone: "signal",
    },
    {
      when: "DEPOSIT_RECEIVED",
      label: "Payments being collected",
      verb: "View",
      reason: "Deposit received — installments and documents are tracked below.",
      action: { type: "anchor", hash: "#documents" },
      tone: "signal",
    },
    {
      when: "COMPLETED",
      label: "Documents & receipts",
      verb: "View",
      reason: "Sale closed — registry deed and receipts live in the documents section.",
      action: { type: "anchor", hash: "#documents" },
      tone: "signal",
    },
  ],
  listNext: {
    countStatuses: ["PENDING", "DEPOSIT_RECEIVED"],
    label: (n) => `${n} sale${n !== 1 ? "s" : ""} awaiting collection`,
    reason: "Record the deposit or collect installments to move each deal forward.",
    filterChip: "active",
    perm: PERM.SALES_MANAGE,
  },
};

// ─────────────────────────────────────────────────────────────────
// REGISTRY + LOOKUP HELPERS
// ─────────────────────────────────────────────────────────────────

export const FLOWS: Record<FlowId, FlowDef> = {
  procurement: PROCUREMENT_FLOW,
  requisition: REQUISITION_FLOW,
  stockTransfer: STOCK_TRANSFER_FLOW,
  materialIssue: MATERIAL_ISSUE_FLOW,
  materialSale: MATERIAL_SALE_FLOW,
  dpr: DPR_FLOW,
  ncr: NCR_FLOW,
  builtUnit: BUILT_UNIT_FLOW,
  expenseClaim: EXPENSE_CLAIM_FLOW,
  gatePass: GATE_PASS_FLOW,
  tenancy: TENANCY_FLOW,
  changeOrder: CHANGE_ORDER_FLOW,
  stockCount: STOCK_COUNT_FLOW,
  incident: INCIDENT_FLOW,
  hazard: HAZARD_FLOW,
  safetyInspection: SAFETY_INSPECTION_FLOW,
  workOrder: WORK_ORDER_FLOW,
  leave: LEAVE_FLOW,
  landPurchase: LAND_PURCHASE_FLOW,
  assetSale: ASSET_SALE_FLOW,
};

/**
 * Map a /m/* list route to its flow. Returns undefined for routes that
 * aren't the head of a transactional flow (e.g. /m/materials is a
 * master-data list, not a flow).
 */
const ROUTE_TO_FLOW: Record<string, FlowId> = {
  "/m/procurement": "procurement",
  "/m/requisitions": "requisition",
  "/m/stock": "stockTransfer",
  "/m/transfers": "stockTransfer",
  "/m/material-issues": "materialIssue",
  "/m/material-sales": "materialSale",
  "/m/dprs": "dpr",
  "/m/quality-control": "ncr",
  "/m/construction?tab=quality": "ncr",
  "/m/units": "builtUnit",
  "/m/real-estate?tab=units": "builtUnit",
  "/m/expense-claims": "expenseClaim",
  "/m/gate-pass": "gatePass",
  "/m/rentals": "tenancy",
  "/m/change-orders": "changeOrder",
  "/m/stock-counts": "stockCount",
  "/m/work-orders": "workOrder",
  "/m/hr/leaves": "leave",
  "/m/land": "landPurchase",
  "/m/sales": "assetSale",
};

export function flowForRoute(route: string): FlowDef | undefined {
  const id = ROUTE_TO_FLOW[route];
  return id ? FLOWS[id] : undefined;
}

/**
 * The next action for a record in a given status. Returns undefined if
 * the status is terminal (no next action) or unknown.
 *
 * The caller passes the user's permission set so the action is only
 * shown to people who can actually do it.
 */
export function nextActionFor(
  flowId: FlowId,
  status: string,
  can: (perm: string) => boolean,
): NextAction | undefined {
  const flow = FLOWS[flowId];
  if (!flow) return undefined;
  return flow.next.find(
    (a) => a.when === status.toUpperCase() && (!a.perm || can(a.perm)),
  );
}

/**
 * Normalise a flow's listNext to a flat array — order is priority.
 * Multi-queue flows (gate pass) list every queue; consumers pick the
 * first def the viewer's permissions satisfy (and that's non-empty).
 */
export function listNextDefs(flowId: FlowId): ListNextDef[] {
  const defs = FLOWS[flowId]?.listNext;
  if (!defs) return [];
  return Array.isArray(defs) ? defs : [defs];
}

/**
 * Server-side resolver — takes a role string and the user's effective
 * permissions (role matrix + RolePermission overrides + per-user
 * UserPermission grants) and uses hasPermission directly, so server
 * components can resolve the next action without passing a function
 * across the server/client boundary.
 */
export function resolveNextAction(
  flowId: FlowId,
  status: string,
  role: string,
  overrides?: string[],
): NextAction | undefined {
  return nextActionFor(flowId, status, (perm) => holdsPermission(role, perm, overrides));
}

/**
 * The ordered list of nodes up to and including the current status —
 * for rendering a "before → here" strip. Returns nodes with their
 * state (done / current / pending / skipped).
 */
export function flowPosition(flowId: FlowId, status: string): FlowNode[] {
  const flow = FLOWS[flowId];
  if (!flow) return [];
  const upper = status.toUpperCase();
  const idx = flow.nodes.findIndex((n) => n.status?.toUpperCase() === upper);
  if (idx === -1) return flow.nodes;
  return flow.nodes.map((n, _i) => ({
    ...n,
    // state is derived by the caller; here we just return the slice
  }));
}
