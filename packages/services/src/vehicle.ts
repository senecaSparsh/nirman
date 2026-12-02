import { prisma } from "@nirman/db";
import { Prisma } from "@nirman/db";

/**
 * Vehicle master + trip log service.
 *
 * Every goods movement (receive, issue, sell, transfer, return, direct
 * purchase) involves a vehicle. This service:
 *  1. Auto-creates/updates the Vehicle master from usage
 *  2. Logs a VehicleTrip linking the vehicle to the movement
 *  3. Provides lookup for autocomplete (by vehicle number)
 */

export const VEHICLE_TYPES = [
  "TRUCK",
  "TEMPO",
  "PICKUP",
  "TRACTOR",
  "MINI_TRUCK",
  "AUTO",
  "CAR",
  "BIKE",
  "CYCLE",
  "HAND_CART",
  "PORTER",
  "OTHER",
] as const;

export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const VEHICLE_TYPE_LABELS: Record<string, string> = {
  TRUCK: "Truck (16-wheeler)",
  TEMPO: "Tempo",
  PICKUP: "Pickup",
  TRACTOR: "Tractor Trolley",
  MINI_TRUCK: "Mini Truck",
  AUTO: "Auto Rickshaw",
  CAR: "Car",
  BIKE: "Bike",
  CYCLE: "Cycle",
  HAND_CART: "Hand Cart",
  PORTER: "Porter (on shoulder)",
  OTHER: "Other",
};

export interface VehicleTripInput {
  vehicleNumber: string;
  vehicleType: string;
  photoUrl?: string;
  driverName?: string;
  driverPhone?: string;
  transporterName?: string;
  movementType: string; // PURCHASE_RECEIPT | STOCK_TRANSFER | etc.
  refType: string; // "GoodsReceipt" | "StockTransfer" | etc.
  refId: string;
  fromLocationId?: string;
  toLocationId?: string;
  photos?: unknown; // JSON array
  companyId: string;
  tx?: Prisma.TransactionClient; // optional: use existing transaction
}

/**
 * Record a vehicle trip — auto-creates/updates the Vehicle master,
 * then creates a VehicleTrip log entry. Should be called inside the
 * same transaction as the movement it's linked to.
 */
export async function recordVehicleTrip(input: VehicleTripInput) {
  const client = input.tx ?? prisma;
  if (!input.vehicleNumber?.trim()) return null;

  const vehicleNumber = input.vehicleNumber.trim().toUpperCase();

  // 1. Upsert the Vehicle master (auto-build from usage)
  const vehicle = await client.vehicle.upsert({
    where: {
      vehicleNumber_companyId: {
        vehicleNumber,
        companyId: input.companyId,
      },
    },
    create: {
      vehicleNumber,
      vehicleType: input.vehicleType || "OTHER",
      photoUrl: input.photoUrl,
      driverName: input.driverName,
      driverPhone: input.driverPhone,
      transporterName: input.transporterName,
      companyId: input.companyId,
      tripCount: 1,
      lastUsedAt: new Date(),
      lastLocationId: input.toLocationId ?? input.fromLocationId,
    },
    update: {
      // Update photo/driver if new info is provided
      photoUrl: input.photoUrl ?? undefined,
      vehicleType: input.vehicleType || undefined,
      driverName: input.driverName ?? undefined,
      driverPhone: input.driverPhone ?? undefined,
      transporterName: input.transporterName ?? undefined,
      tripCount: { increment: 1 },
      lastUsedAt: new Date(),
      lastLocationId: input.toLocationId ?? input.fromLocationId ?? undefined,
    },
  });

  // 2. Create the trip log
  const trip = await client.vehicleTrip.create({
    data: {
      vehicleId: vehicle.id,
      movementType: input.movementType,
      refType: input.refType,
      refId: input.refId,
      fromLocationId: input.fromLocationId,
      toLocationId: input.toLocationId,
      driverName: input.driverName,
      driverPhone: input.driverPhone,
      transporterName: input.transporterName,
      photos: input.photos as never,
      companyId: input.companyId,
    },
  });

  return { vehicle, trip };
}

/**
 * Search vehicles by number — for autocomplete in forms.
 * Returns matching vehicles with last-used info for auto-fill.
 */
export async function searchVehicles(companyId: string, query: string, limit = 10) {
  if (!query.trim()) return [];
  return prisma.vehicle.findMany({
    where: {
      companyId,
      deletedAt: null,
      vehicleNumber: { contains: query.trim().toUpperCase(), mode: "insensitive" },
    },
    select: {
      id: true,
      vehicleNumber: true,
      vehicleType: true,
      photoUrl: true,
      driverName: true,
      driverPhone: true,
      transporterName: true,
      tripCount: true,
      lastUsedAt: true,
    },
    take: limit,
    orderBy: { lastUsedAt: "desc" },
  });
}

/**
 * Get a vehicle's trip history.
 */
export async function getVehicleHistory(vehicleId: string, limit = 50) {
  return prisma.vehicleTrip.findMany({
    where: { vehicleId },
    include: {
      vehicle: { select: { vehicleNumber: true, vehicleType: true, photoUrl: true } },
      fromLocation: { select: { name: true } },
      toLocation: { select: { name: true } },
    },
    orderBy: { timestamp: "desc" },
    take: limit,
  });
}

/**
 * List all vehicles for a company with trip stats.
 */
export async function listVehicles(companyId: string) {
  return prisma.vehicle.findMany({
    where: { companyId, deletedAt: null },
    orderBy: { lastUsedAt: "desc" },
  });
}

export interface CreateVehicleInput {
  vehicleNumber: string;
  vehicleType: string;
  photoUrl?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  transporterName?: string | null;
  companyId: string;
}

/**
 * Manually create a Vehicle master record (without a trip).
 *
 * Vehicles normally auto-build from goods movements via `recordVehicleTrip`,
 * but the owner can also pre-register a vehicle (e.g. a new truck joins the
 * fleet) before it's used on any movement. The (vehicleNumber, companyId)
 * pair is unique — a duplicate throws a clear error the caller can surface.
 */
export async function createVehicle(input: CreateVehicleInput) {
  const vehicleNumber = input.vehicleNumber.trim().toUpperCase();
  if (!vehicleNumber) throw new Error("Vehicle number is required");

  return prisma.vehicle.create({
    data: {
      vehicleNumber,
      vehicleType: input.vehicleType || "OTHER",
      photoUrl: input.photoUrl ?? null,
      driverName: input.driverName?.trim() || null,
      driverPhone: input.driverPhone?.trim() || null,
      transporterName: input.transporterName?.trim() || null,
      companyId: input.companyId,
      tripCount: 0,
    },
  });
}

/**
 * Daily cron sweep — vehicle compliance validity (insurance / fitness /
 * permit / PUC / driver license). These are the silent-expiry exposures:
 * nothing in the business reminds anyone, and discovery happens through
 * the loss itself — an accident with lapsed insurance is uninsured, a
 * lapsed fitness certificate is a fine at every checkpoint, an expired
 * driver license makes the company vicariously liable. Registered
 * vehicles only in practice: unregistered equipment (cycles, porters)
 * simply leaves every field NULL and never enters the sweep.
 */
export async function checkVehicleComplianceExpiry(daysAhead = 30): Promise<{
  checked: number;
  expiring: number;
  notified: number;
}> {
  const { sendNotification } = await import("./notifications");
  const { NotificationEventType } = await import("./notification-event-bus");

  const now = new Date();
  const cutoff = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  const inWindow = { gte: now, lte: cutoff };
  const expired = { lt: now };

  const vehicles = await prisma.vehicle.findMany({
    where: {
      deletedAt: null,
      OR: [
        { insuranceValidTill: inWindow },
        { fitnessValidTill: inWindow },
        { permitValidTill: inWindow },
        { pucValidTill: inWindow },
        { driverLicenseTill: inWindow },
        { insuranceValidTill: expired },
        { fitnessValidTill: expired },
        { permitValidTill: expired },
        { pucValidTill: expired },
        { driverLicenseTill: expired },
      ],
    },
    select: {
      id: true,
      vehicleNumber: true,
      vehicleType: true,
      companyId: true,
      insuranceValidTill: true,
      fitnessValidTill: true,
      permitValidTill: true,
      pucValidTill: true,
      driverLicenseTill: true,
    },
  });

  let expiring = 0;
  let notified = 0;
  for (const v of vehicles) {
    const exposures: string[] = [];
    const fields: Array<[string, Date | null]> = [
      ["Insurance", v.insuranceValidTill],
      ["Fitness certificate", v.fitnessValidTill],
      ["Permit", v.permitValidTill],
      ["PUC", v.pucValidTill],
      ["Driver license", v.driverLicenseTill],
    ];
    for (const [label, till] of fields) {
      if (!till) continue;
      const days = Math.ceil((till.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
      if (days < 0) exposures.push(`${label} EXPIRED ${-days} day(s) ago`);
      else if (days <= daysAhead) exposures.push(`${label} expires in ${days} day(s)`);
    }
    if (exposures.length === 0) continue;
    expiring += 1;

    // De-duplicate per vehicle per week — the cron runs daily.
    const recent = await prisma.notificationLog.findFirst({
      where: {
        companyId: v.companyId,
        eventType: NotificationEventType.VEHICLE_COMPLIANCE_EXPIRING,
        createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
        metadata: { path: ["vehicleId"], equals: v.id },
      },
      select: { id: true },
    });
    if (recent) continue;

    const recipients = await prisma.user.findMany({
      where: { companyId: v.companyId, role: { in: ["OWNER", "ADMIN"] } },
      select: { id: true },
    });
    const hasLapsed = exposures.some((e) => e.includes("EXPIRED"));
    const message = `Vehicle ${v.vehicleNumber} (${v.vehicleType}): ${exposures.join("; ")}. Renew before the next trip — a lapsed document means fines at every checkpoint and uninsured liability in an accident.`;
    for (const r of recipients) {
      await sendNotification({
        companyId: v.companyId,
        eventType: NotificationEventType.VEHICLE_COMPLIANCE_EXPIRING,
        channel: "IN_APP",
        recipient: r.id,
        subject: hasLapsed ? `Vehicle compliance LAPSED — ${v.vehicleNumber}` : `Vehicle compliance expiring — ${v.vehicleNumber}`,
        message,
        userId: r.id,
        metadata: { vehicleId: v.id },
      });
      notified += 1;
    }
  }
  return { checked: vehicles.length, expiring, notified };
}

/**
 * Daily cron sweep — fuel-variance detection. Compares each vehicle's
 * realised km/litre (odometer delta ÷ fuel drawn, rolling over recent trips)
 * against its own baseline. Diesel siphoning is the most normalised theft
 * in Indian construction precisely because no expected-vs-actual reference
 * exists; once the baseline exists, the variance surfaces instead of the
 * driver. Visibility, not policing — a falling number ends the practice.
 */
export async function checkFuelVariance(): Promise<{
  checked: number;
  flagged: number;
  notified: number;
}> {
  const { sendNotification } = await import("./notifications");
  const { NotificationEventType } = await import("./notification-event-bus");

  const vehicles = await prisma.vehicle.findMany({
    where: { deletedAt: null, kmplBaseline: { not: null } },
    select: { id: true, vehicleNumber: true, companyId: true, kmplBaseline: true },
  });

  let checked = 0;
  let flagged = 0;
  let notified = 0;
  for (const v of vehicles) {
    // Trips that carry both numbers, oldest first, so consecutive odometer
    // deltas can be paired with the fuel drawn on the later trip.
    const trips = await prisma.vehicleTrip.findMany({
      where: { vehicleId: v.id, odometerKm: { not: null }, fuelIssuedLitres: { not: null, gt: 0 } },
      orderBy: { timestamp: "asc" },
      take: 30,
      select: { odometerKm: true, fuelIssuedLitres: true },
    });
    if (trips.length < 2) continue;
    checked += 1;

    let distance = 0;
    let fuel = 0;
    for (let i = 1; i < trips.length; i++) {
      const delta = Number(trips[i]!.odometerKm) - Number(trips[i - 1]!.odometerKm);
      // Odometer resets/replacements produce negative deltas — skip those pairs
      // rather than corrupting the rolling average with nonsense.
      if (delta > 0 && delta < 2000) {
        distance += delta;
        fuel += Number(trips[i]!.fuelIssuedLitres);
      }
    }
    if (fuel <= 0 || distance <= 0) continue;
    const realisedKmpl = distance / fuel;
    const baseline = Number(v.kmplBaseline);
    // 20% tolerance — load, terrain and idle time legitimately move the
    // number; below 80% of baseline is the theft/leak/mechanical-fault zone.
    if (realisedKmpl >= baseline * 0.8) continue;
    flagged += 1;

    const now = new Date();
    const recent = await prisma.notificationLog.findFirst({
      where: {
        companyId: v.companyId,
        eventType: NotificationEventType.FUEL_VARIANCE_FLAGGED,
        createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
        metadata: { path: ["vehicleId"], equals: v.id },
      },
      select: { id: true },
    });
    if (recent) continue;

    const recipients = await prisma.user.findMany({
      where: { companyId: v.companyId, role: { in: ["OWNER", "ADMIN"] } },
      select: { id: true, name: true },
    });
    const message = `Vehicle ${v.vehicleNumber} is returning ${realisedKmpl.toFixed(1)} km/l against its ${baseline} km/l baseline (${Math.round((1 - realisedKmpl / baseline) * 100)}% below). Over ${Math.round(distance)} km that is roughly ${(fuel - distance / baseline).toFixed(1)} litres unaccounted. Check for fuel pilferage, a fuel-system leak, or a fault dragging mileage.`;
    for (const r of recipients) {
      await sendNotification({
        companyId: v.companyId,
        eventType: NotificationEventType.FUEL_VARIANCE_FLAGGED,
        channel: "IN_APP",
        recipient: r.id,
        recipientName: r.name,
        subject: `Fuel variance — ${v.vehicleNumber} at ${realisedKmpl.toFixed(1)} km/l vs ${baseline} baseline`,
        message,
        userId: r.id,
        metadata: { vehicleId: v.id },
      });
      notified += 1;
    }
  }
  return { checked, flagged, notified };
}
