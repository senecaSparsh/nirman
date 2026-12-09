// What one company's owner copy contains. Every Prisma model must be classified here;
// scope.test.ts fails for any model that is missing, misspelled, or scoped through a broken path.
//   company   rows carry companyId
//   self      the company row itself
//   members   users whose home company or membership is this company
//   via       rows reach the company through relations; "name[]" marks a to-many hop
//   shared    platform-wide counters or catalogues with no company data
//   excluded  never copied; the reason is written to the manifest

export type Scope =
  | { kind: "company" }
  | { kind: "self" }
  | { kind: "members" }
  | { kind: "via"; paths: string[][] }
  | { kind: "shared"; reason: string }
  | { kind: "excluded"; reason: string };

const COMPANY: Scope = { kind: "company" };
const via = (...path: string[]): Scope => ({ kind: "via", paths: [path] });
const viaAny = (...paths: string[][]): Scope => ({ kind: "via", paths });
const shared = (reason: string): Scope => ({ kind: "shared", reason });
const excluded = (reason: string): Scope => ({ kind: "excluded", reason });

export const OWNER_COPY_SCOPE: Record<string, Scope> = {
  Company: { kind: "self" },
  User: { kind: "members" },
  UserCompany: COMPANY,
  UserScope: via("userCompany"),
  UserPermission: via("userCompany"),
  UserPreference: COMPANY,
  CustomRole: COMPANY,
  RolePermission: excluded("cross-tenant role defaults shared by every company; a platform setting, not company data"),
  Session: excluded("login sessions; users sign in again after a restore"),
  Account: excluded("password hashes and OAuth tokens"),
  Passkey: excluded("bound to the web address; users register again after a move"),
  Verification: excluded("one-time verification tokens"),
  PhoneOtp: excluded("one-time codes that expire within minutes"),
  IdempotencyKey: excluded("request replay cache of the source host"),

  Employee: COMPANY,
  EmployeeBenefit: via("employee"),
  SalaryComponent: via("employee"),
  SalaryHistory: COMPANY,
  EmployeeResource: COMPANY,
  EmployeeExit: COMPANY,
  EmployeeAdvance: COMPANY,
  LeaveRequest: COMPANY,
  StatutoryPayment: COMPANY,
  WorkerAttendance: COMPANY,
  AttendanceCorrectionRequest: COMPANY,
  PayrollPeriod: COMPANY,
  PayrollLine: via("payrollPeriod"),
  PayrollLineComponent: via("payrollLine", "payrollPeriod"),
  Crew: COMPANY,
  Department: COMPANY,

  Project: COMPANY,
  ProjectPhase: via("project"),
  ProjectAssignment: via("project"),
  ProjectCost: via("project"),
  BuiltUnit: via("project"),
  BoqItem: via("project"),
  RateAnalysis: via("boqItem", "project"),
  RateAnalysisLine: via("rateAnalysis", "boqItem", "project"),
  WbsNode: via("project"),
  WbsDependency: via("predecessor", "project"),
  MeasurementBookEntry: via("project"),
  DailyProgressReport: COMPANY,
  DPRMaterialLine: via("dpr"),
  DPRLaborLine: via("dpr"),
  LandSeller: COMPANY,
  LandPurchase: COMPANY,
  LandCostComponent: via("landPurchase"),
  LandPurchasePayment: via("landPurchase"),
  LandPurchasePaymentSchedule: via("landPurchase"),
  LandPurchasePaymentScheduleItem: via("paymentSchedule", "landPurchase"),
  LandParcel: via("landPurchase"),
  LandPartition: via("parentParcel", "landPurchase"),
  LegalDocument: COMPANY,
  EscrowWithdrawal: COMPANY,
  BocwCessPayment: COMPANY,
  PortalListing: COMPANY,

  Supplier: COMPANY,
  Subcontractor: COMPANY,
  Material: COMPANY,
  MaterialCategory: COMPANY,
  MaterialLot: COMPANY,
  StandardConsumption: COMPANY,
  StockLocation: COMPANY,
  StockLocationItem: via("location"),
  StockMovement: via("material"),
  StockTransfer: via("fromLocation"),
  StockTransferLine: via("stockTransfer", "fromLocation"),
  StockCount: via("location"),
  StockCountLine: via("stockCount", "location"),
  ScrapGeneration: COMPANY,
  ScrapGenerationLine: via("scrapGeneration"),
  PurchaseOrder: COMPANY,
  PurchaseOrderLine: via("purchaseOrder"),
  PurchaseOrderCharge: via("purchaseOrder"),
  GoodsReceipt: via("purchaseOrder"),
  GoodsReceiptLine: via("goodsReceipt", "purchaseOrder"),
  MaterialRequisition: viaAny(["project"], ["department"]),
  MaterialRequisitionLine: viaAny(["requisition", "project"], ["requisition", "department"]),
  QuotationRequest: COMPANY,
  QuotationRequestLine: via("quotationRequest"),
  VendorQuote: viaAny(["requisition", "project"], ["requisition", "department"], ["quotationRequest"]),
  VendorQuoteLine: viaAny(
    ["vendorQuote", "requisition", "project"],
    ["vendorQuote", "requisition", "department"],
    ["vendorQuote", "quotationRequest"],
  ),
  SupplierPayment: COMPANY,
  SupplierInvoice: COMPANY,
  SupplierReturn: COMPANY,
  SupplierReturnLine: via("supplierReturn"),
  DirectPurchase: COMPANY,
  DirectPurchaseLine: via("directPurchase"),
  MaterialIssue: viaAny(["project"], ["department"]),
  MaterialIssueLine: viaAny(["materialIssue", "project"], ["materialIssue", "department"]),
  GatePass: COMPANY,
  GatePassLine: via("gatePass"),
  Vehicle: COMPANY,
  VehicleTrip: COMPANY,
  Equipment: COMPANY,
  EquipmentUsageLog: COMPANY,
  EquipmentAssignment: via("equipment"),
  EquipmentMaintenance: via("equipment"),
  HsnGstRate: shared("GST rate master shared by every company; no company data"),
  NumberSequence: shared(
    "document-number counters; companies without a code share one series, so the whole table keeps numbering gap-free after a restore",
  ),

  Customer: COMPANY,
  Lead: COMPANY,
  LeadActivity: via("lead"),
  Broker: COMPANY,
  AssetSale: COMPANY,
  AssetSalePayment: via("assetSale"),
  SaleExpense: via("assetSale"),
  SaleTerm: via("assetSale"),
  PaymentSchedule: via("assetSale"),
  PaymentScheduleItem: via("paymentSchedule", "assetSale"),
  MaterialSale: COMPANY,
  MaterialSaleLine: via("materialSale"),
  MaterialSalePayment: via("sale"),
  MaterialSaleReturn: COMPANY,
  MaterialSaleReturnLine: via("materialSaleReturn"),
  Tenancy: COMPANY,
  RentalPayment: via("tenancy"),
  RenovationProject: COMPANY,
  RenovationCost: via("renovationProject"),
  RateContract: COMPANY,

  ExpenseCategory: COMPANY,
  Expense: COMPANY,
  ExpenseClaim: COMPANY,
  ExpenseClaimLine: via("claim"),
  PettyCashFloat: COMPANY,
  PettyCashTopUp: via("float"),
  RecurringExpense: COMPANY,
  ExpenseBudget: COMPANY,
  GlAccount: COMPANY,
  JournalEntry: COMPANY,
  JournalLine: via("journalEntry"),
  ClosedPeriodOverride: COMPANY,
  AuditLog: COMPANY,
  TallySyncLog: COMPANY,

  ChangeOrder: COMPANY,
  ChangeOrderLine: via("changeOrder"),
  SubcontractorWorkOrder: COMPANY,
  SubcontractorWorkOrderLine: via("workOrder"),
  WorkOrderMilestone: via("workOrder"),
  RaBill: COMPANY,
  RaBillLine: via("raBill"),
  NonConformanceReport: COMPANY,
  Capa: COMPANY,
  SafetyIncident: COMPANY,
  SafetyHazard: COMPANY,
  SafetyInspection: COMPANY,
  Workflow: COMPANY,
  WorkflowRun: via("workflow"),
  ScheduledWorkflow: via("workflow"),
  Task: via("assignedTo", "memberships[]"),
  SubTask: via("task", "assignedTo", "memberships[]"),
  TaskComment: via("task", "assignedTo", "memberships[]"),
  TaskActivity: via("task", "assignedTo", "memberships[]"),
  TaskDependency: viaAny(["blocker", "assignedTo", "memberships[]"], ["blockedBy", "assignedTo", "memberships[]"]),
  TaskTimeLog: via("task", "assignedTo", "memberships[]"),

  NotificationTemplate: COMPANY,
  NotificationLog: COMPANY,
  NotificationPreference: COMPANY,
  InAppNotification: COMPANY,
  PushSubscription: excluded("device push endpoints; each device subscribes again after a move"),
  Feedback: COMPANY,
  ErrorLog: excluded("runtime diagnostics, not business records"),
  BankSms: COMPANY,
  SmsLog: COMPANY,
  SmsOutbox: excluded("queued outgoing messages; copying them would send duplicates after a restore"),
  SmsIngestToken: excluded("bearer tokens for SMS forwarding apps; create new tokens after a move"),
  IntegrationConfig: excluded("provider credentials encrypted with the source host's key; re-enter them after a move"),
  TelephonyProviderConfig: excluded("telephony provider secrets; re-enter them after a move"),
  BackupRecord: excluded("backup-run history of the source host"),
  CompanyPhone: COMPANY,
  PhoneAssignment: via("companyPhone"),
  CallTag: COMPANY,
  CallLog: COMPANY,
  CallNote: via("callLog"),
  CallLogTag: via("callLog"),
  Voicemail: via("callLog"),
  CallRecording: via("callLog"),
  RecordingAccessLog: via("recording", "callLog"),
  ConsentPolicy: COMPANY,
  ConsentAcceptance: via("consentPolicy"),

  Upload: COMPANY,
  EntityAttachment: COMPANY,
};

export const REDACTED_FIELDS: Record<string, string[]> = { Employee: ["contractToken", "offerToken"] };
export const CLEARED_IF_FOREIGN: Record<string, string[]> = { Company: ["parentCompanyId"], User: ["companyId"] };
export const SCRUBBED_JSON_COLUMNS: Record<string, string[]> = { AuditLog: ["before", "after"] };

function nest(path: string[], leaf: Record<string, unknown>): Record<string, unknown> {
  return path.reduceRight<Record<string, unknown>>((inner, seg) => {
    const many = seg.endsWith("[]");
    return { [many ? seg.slice(0, -2) : seg]: many ? { some: inner } : inner };
  }, leaf);
}

export function scopeWhere(model: string, companyId: string): Record<string, unknown> {
  const scope = OWNER_COPY_SCOPE[model];
  if (!scope) throw new Error(`owner copy: ${model} is not classified`);
  switch (scope.kind) {
    case "company":
      return { companyId };
    case "self":
      return { id: companyId };
    case "members":
      return { OR: [{ companyId }, { memberships: { some: { companyId } } }] };
    case "via": {
      const filters = scope.paths.map((path) => nest(path, { companyId }));
      const [only] = filters;
      return filters.length === 1 && only ? only : { OR: filters };
    }
    case "shared":
      return {};
    case "excluded":
      throw new Error(`owner copy: ${model} is excluded from owner copies`);
  }
}
