'use strict';

// Runtime-only geometry measured against the generated UAT backgrounds.
// This contract is intentionally separate from official sample evidence.
const CONTRACT_VERSION = 'generated-visual-coordinate-v7';
const REVIEW_STATUS = 'generated_visual_agent_approved';
// WeChat's lazy-code loader does not register required JSON as a module.
const MANUAL_OVERRIDES = require('./generated-sample-coordinate-overrides');

const DIGITAL = {
  'form.invoiceName': [33, 5.4, 34, 5.0],
  'form.invoiceNumber': [80, 11.0, 15, 2.8],
  'form.invoiceDate': [12, 13.2, 18, 3.0],
  'form.companyName': [61, 18.4, 34, 3.0],
  'form.taxNumber': [61, 22.5, 34, 3.0],
  'seller.companyName': [13, 18.4, 34, 3.0],
  'seller.taxNumber': [15, 22.5, 32, 3.0],
  'seller.addressPhone': [15, 26.5, 32, 3.0],
  'seller.bankAccount': [15, 30.6, 32, 3.0],
  'items.0.name': [4.2, 39.6, 20.5, 3.4],
  'items.0.specification': [25.6, 39.6, 8.5, 3.4],
  'items.0.unit': [35.0, 39.6, 7.5, 3.4],
  'items.0.quantity': [44.3, 39.6, 8.5, 3.4],
  'items.0.unitPrice': [54.6, 39.6, 9.7, 3.4],
  'items.0.amount': [65.5, 39.6, 10.7, 3.4],
  'items.0.taxRate': [77.3, 39.6, 7.7, 3.4],
  'items.0.taxAmount': [86.0, 39.6, 10.2, 3.4],
  'totals.amountWithoutTax': [65.5, 67.0, 10.7, 3.0],
  'totals.taxAmount': [86.0, 67.0, 10.2, 3.0],
  'totals.uppercaseAmount': [38.3, 72.5, 28.5, 3.1],
  'totals.amountWithTax': [74.0, 72.5, 22.0, 3.1],
  'form.remark': [7.2, 79.0, 88.8, 8.3],
  'form.drawer': [9.0, 89.2, 16.0, 2.5]
};

// The electronic VAT background has a different column grid and a taller
// item area than the digital-invoice background. Reusing DIGITAL here placed
// item values over the header row and totals inside the item body.
const ELECTRONIC = {
  'form.invoiceName': [33, 5.4, 34, 5.0],
  'form.invoiceNumber': [80, 8.2, 15, 2.8],
  'form.invoiceDate': [80, 11.4, 15, 3.0],
  'form.companyName': [61, 18.4, 34, 3.0],
  'form.taxNumber': [61, 22.5, 34, 3.0],
  'seller.companyName': [13, 18.4, 34, 3.0],
  'seller.taxNumber': [15, 22.5, 32, 3.0],
  'seller.addressPhone': [15, 26.5, 32, 3.0],
  'seller.bankAccount': [15, 30.6, 32, 3.0],
  'items.0.name': [4.2, 42.8, 13.2, 3.4],
  'items.0.specification': [18.2, 42.8, 13.0, 3.4],
  'items.0.unit': [32.5, 42.8, 7.8, 3.4],
  'items.0.quantity': [41.5, 42.8, 8.4, 3.4],
  'items.0.unitPrice': [50.8, 42.8, 9.1, 3.4],
  'items.0.amount': [61.0, 42.8, 11.5, 3.4],
  'items.0.taxRate': [73.5, 42.8, 10.7, 3.4],
  'items.0.taxAmount': [85.2, 42.8, 11.9, 3.4],
  'totals.amountWithoutTax': [61.0, 75.2, 11.5, 3.0],
  'totals.taxAmount': [85.2, 75.2, 11.9, 3.0],
  'totals.uppercaseAmount': [18.0, 75.2, 31.0, 3.1],
  'totals.amountWithTax': [73.5, 75.2, 10.7, 3.1],
  'form.remark': [7.2, 82.0, 88.8, 7.5],
  'form.drawer': [9.0, 89.7, 16.0, 2.5]
};

const SCENARIO = {
  construction: {
    'form.scenarioFields.constructionLocation': [4.2, 57.0, 29.0, 3.4],
    'form.scenarioFields.constructionProjectName': [35.0, 57.0, 31.0, 3.4],
    'form.scenarioFields.constructionCrossRegionFlag': [68.0, 57.0, 28.0, 3.4]
  },
  cargo_transport: {
    'form.scenarioFields.transportVehicleType': [4.2, 57.0, 16.5, 3.4],
    'form.scenarioFields.transportVehicleNumber': [22.0, 57.0, 17.0, 3.4],
    'form.scenarioFields.departurePlace': [40.3, 57.0, 17.0, 3.4],
    'form.scenarioFields.arrivalPlace': [58.6, 57.0, 17.0, 3.4],
    'form.scenarioFields.cargoName': [76.9, 57.0, 19.1, 3.4]
  },
  real_estate_lease: {
    'form.scenarioFields.propertyCertificateNo': [4.2, 56.0, 27.0, 3.4],
    'form.scenarioFields.areaUnit': [32.5, 56.0, 13.0, 3.4],
    'form.scenarioFields.area': [46.8, 56.0, 13.0, 3.4],
    'form.scenarioFields.realEstateAddress': [61.1, 56.0, 34.9, 3.4],
    'form.scenarioFields.leaseStartDate': [4.2, 61.0, 27.0, 3.4],
    'form.scenarioFields.leaseEndDate': [32.5, 61.0, 27.0, 3.4],
    'form.scenarioFields.crossCityFlag': [61.1, 61.0, 34.9, 3.4]
  }
};

const PAPER = {
  'form.invoiceName': [35, 4.8, 30, 4.2],
  'form.invoiceNumber': [80, 7.5, 15, 2.8],
  'form.invoiceDate': [80, 11.6, 15, 2.8],
  'form.companyName': [11.5, 17.2, 35.0, 3.0],
  'form.taxNumber': [15.5, 21.3, 31.0, 3.0],
  'form.address': [15.5, 25.3, 18.0, 3.0],
  'form.phone': [34.5, 25.3, 12.0, 3.0],
  'form.bankName': [15.5, 29.3, 18.0, 3.0],
  'form.bankAccount': [34.5, 29.3, 12.0, 3.0],
  'seller.companyName': [57.0, 17.2, 36.0, 3.0],
  'seller.taxNumber': [62.0, 21.3, 31.0, 3.0],
  'seller.addressPhone': [62.0, 25.3, 31.0, 3.0],
  'seller.bankAccount': [62.0, 29.3, 31.0, 3.0],
  'items.0.name': [9.3, 38.2, 19.0, 3.4],
  'items.0.specification': [29.2, 38.2, 9.3, 3.4],
  'items.0.unit': [39.3, 38.2, 5.0, 3.4],
  'items.0.quantity': [45.2, 38.2, 8.1, 3.4],
  'items.0.unitPrice': [54.0, 38.2, 8.0, 3.4],
  'items.0.amount': [63.0, 38.2, 12.0, 3.4],
  'items.0.taxRate': [76.3, 38.2, 7.0, 3.4],
  'items.0.taxAmount': [84.5, 38.2, 11.5, 3.4],
  'totals.uppercaseAmount': [13.5, 65.5, 46.0, 4.0],
  'totals.amountWithoutTax': [75.0, 65.3, 20.5, 3.4],
  'totals.taxAmount': [75.0, 70.0, 20.5, 3.4],
  'totals.amountWithTax': [75.0, 74.5, 20.5, 3.4],
  'form.remark': [7.0, 79.0, 88.5, 8.0],
  'form.drawer': [58.0, 89.0, 12.0, 2.8]
};

const TOLL_GENERIC = {
  'form.invoiceName': [31, 4.5, 38, 5.0],
  'form.invoiceNumber': [80, 10.5, 15, 2.8],
  'form.invoiceDate': [80, 14.0, 15, 2.8],
  'form.companyName': [9, 22.0, 38, 3.0],
  'form.taxNumber': [9, 26.0, 38, 3.0],
  'seller.companyName': [58, 22.0, 38, 3.0],
  'seller.taxNumber': [58, 26.0, 38, 3.0],
  'seller.addressPhone': [58, 30.0, 38, 3.0],
  'seller.bankAccount': [58, 33.2, 38, 3.0],
  'items.0.name': [3.0, 65.0, 13.0, 4.0],
  'items.0.specification': [17.0, 65.0, 11.0, 4.0],
  'items.0.unit': [29.0, 65.0, 8.0, 4.0],
  'items.0.quantity': [38.0, 65.0, 8.0, 4.0],
  'items.0.unitPrice': [47.0, 65.0, 10.0, 4.0],
  'items.0.amount': [58.0, 65.0, 11.0, 4.0],
  'items.0.taxRate': [70.0, 65.0, 10.0, 4.0],
  'items.0.taxAmount': [81.0, 65.0, 15.0, 4.0],
  'totals.amountWithoutTax': [58.0, 75.0, 11.0, 3.5],
  'totals.taxAmount': [81.0, 75.0, 15.0, 3.5],
  'totals.uppercaseAmount': [18.0, 82.0, 50.0, 3.5],
  'totals.amountWithTax': [74.0, 82.0, 22.0, 3.5],
  'form.remark': [22.0, 88.0, 58.0, 3.2],
  'form.drawer': [82.0, 88.0, 14.0, 3.2]
};

const TOLL_SPECIALIZED = {
  'form.companyName': [9, 22.0, 38, 3.0],
  'form.taxNumber': [9, 26.0, 38, 3.0],
  'seller.companyName': [58, 22.0, 38, 3.0],
  'seller.taxNumber': [58, 26.0, 38, 3.0],
  'items.0.name': [15.0, 38.0, 80.0, 3.5],
  'transport.vehicleNumber': [15.0, 45.0, 25.0, 3.5],
  'transport.vehicleType': [57.0, 45.0, 38.0, 3.5],
  'form.special.passDateStart': [15.0, 52.0, 31.0, 3.5],
  'form.special.passDateEnd': [67.0, 52.0, 28.0, 3.5],
  'items.0.amount': [18.0, 66.0, 30.0, 4.0],
  'items.0.taxRate': [52.0, 66.0, 14.0, 4.0],
  'items.0.taxAmount': [68.0, 66.0, 14.0, 4.0],
  'totals.amountWithTax': [84.0, 66.0, 12.0, 4.0]
};

const VEHICLE_GENERIC = {
  'form.invoiceName': [32, 4.2, 36, 4.5],
  'form.invoiceNumber': [80, 10.0, 15, 2.8],
  'form.invoiceDate': [80, 13.4, 15, 2.8],
  'form.companyName': [8, 18.0, 40, 2.8],
  'form.taxNumber': [20, 21.5, 28, 2.8],
  'seller.companyName': [56, 18.0, 39, 2.8],
  'seller.taxNumber': [67, 21.5, 28, 2.8],
  'seller.addressPhone': [56, 25.0, 39, 2.8],
  'seller.bankAccount': [56, 29.0, 39, 2.8],
  'items.0.name': [13, 42.3, 35, 3.0],
  'items.0.specification': [60, 42.3, 35, 3.0],
  'items.0.unit': [13, 49.0, 10, 3.0],
  'items.0.quantity': [25, 49.0, 10, 3.0],
  'items.0.unitPrice': [75, 64.5, 20, 3.0],
  'items.0.amount': [75, 67.8, 20, 3.0],
  'items.0.taxRate': [57, 71.1, 13, 3.0],
  'items.0.taxAmount': [75, 71.1, 20, 3.0],
  'totals.amountWithoutTax': [57, 64.5, 13, 3.0],
  'totals.taxAmount': [57, 67.8, 13, 3.0],
  'totals.uppercaseAmount': [20, 72.3, 28, 2.8],
  'totals.amountWithTax': [75, 76.0, 20, 2.8],
  'form.remark': [8, 82.0, 40, 6.0],
  'form.drawer': [8, 89.0, 40, 3.0]
};

const VEHICLE_UNIFORM = {
  'form.companyName': [8, 18.0, 40, 2.8],
  'form.taxNumber': [20, 21.5, 28, 2.8],
  'seller.companyName': [56, 18.0, 39, 2.8],
  'seller.taxNumber': [67, 21.5, 28, 2.8],
  'form.special.vehicleModel': [13, 45.3, 35, 2.8],
  'form.special.vin': [60, 42.3, 35, 2.8],
  'form.special.engineNumber': [60, 45.3, 35, 2.8],
  'form.special.vehiclePlateNumber': [13, 48.5, 35, 2.8],
  'items.0.unitPrice': [75, 64.5, 20, 3.0],
  'items.0.taxRate': [75, 68.0, 20, 3.0],
  'totals.amountWithTax': [75, 72.5, 20, 3.2]
};

const ROLL = {
  'seller.companyName': [24, 11.0, 68, 2.8],
  'seller.taxNumber': [24, 14.3, 68, 2.8],
  'form.companyName': [24, 25.0, 68, 2.8],
  'form.taxNumber': [24, 28.2, 68, 2.8],
  'items.0.name': [8, 40.7, 33, 3.2],
  'items.0.quantity': [56, 40.7, 11, 3.2],
  'items.0.unitPrice': [69, 40.7, 12, 3.2],
  'items.0.amount': [83, 40.7, 11, 3.2],
  'items.0.taxAmount': [83, 45.0, 11, 3.2],
  'totals.amountWithTax': [66, 77.0, 27, 3.5],
  'form.drawer': [66, 89.0, 27, 3.0]
};

const RAIL = {
  'form.special.passengerName': [8, 20.0, 20, 4.0],
  'form.special.idNumber': [29, 20.0, 17, 4.0],
  'form.special.trainNumber': [54, 20.0, 36, 4.0],
  'form.special.departureStation': [8, 38.5, 33, 5.0],
  'form.special.arrivalStation': [54, 38.5, 36, 5.0],
  'form.special.departureTime': [54, 54.8, 36, 5.0],
  'form.special.seatClass': [8, 70.7, 33, 5.0],
  'form.special.fare': [54, 70.7, 36, 5.0]
};

const AIR = {
  'form.special.passengerName': [18, 14.5, 37, 3.5],
  'form.special.idNumber': [18, 22.5, 37, 3.5],
  'form.special.departureAirport': [8.3, 45.0, 9.0, 4.0],
  'form.special.arrivalAirport': [18.0, 45.0, 9.0, 4.0],
  'form.special.flightNumber': [38.0, 45.0, 8.0, 4.0],
  'form.special.departureTime': [55.0, 45.0, 8.0, 4.0],
  'form.special.seatClass': [71.0, 45.0, 7.5, 4.0],
  'form.special.fare': [81.5, 76.0, 14.5, 3.8]
};

const TAXI = {
  'form.special.taxiNumber': [12, 26.0, 25, 11.0],
  'form.special.date': [51, 26.0, 10, 11.0],
  'form.special.startMileage': [15, 55.0, 8, 12.0],
  'form.special.endMileage': [62, 55.0, 7, 12.0],
  'form.special.fare': [85, 55.0, 10, 12.0]
};

function imageName(imagePath = '') {
  return String(imagePath).replace(/\\/g, '/').split('/').pop();
}

function scenarioName(variantKey = '') {
  const index = String(variantKey).lastIndexOf('::');
  return index >= 0 ? String(variantKey).slice(index + 2) : '';
}

function profileFor({ templateKey = '', variantKey = '', imagePath = '' } = {}) {
  const name = imageName(imagePath);
  if (templateKey === 'toll') return { name: 'toll-specialized', fields: TOLL_SPECIALIZED, itemStep: 0 };
  if (/toll/.test(name)) return { name: 'toll-generic', fields: TOLL_GENERIC, itemStep: 4.5 };
  if (templateKey === 'vehicle' && variantKey !== 'digital-vehicle') {
    return { name: 'vehicle-uniform', fields: VEHICLE_UNIFORM, itemStep: 0 };
  }
  if (/vehicle/.test(name)) return { name: 'vehicle-generic', fields: VEHICLE_GENERIC, itemStep: 3.5 };
  if (/^paper-/.test(name)) return { name: 'paper', fields: PAPER, itemStep: 4.5 };
  if (/^electronic-/.test(name)) return { name: 'electronic', fields: ELECTRONIC, itemStep: 5.4 };
  if (/^roll-/.test(name)) return { name: 'roll', fields: ROLL, itemStep: 4.5 };
  if (name === 'rail.png') return { name: 'rail', fields: RAIL, itemStep: 0 };
  if (name === 'air.png') return { name: 'air', fields: AIR, itemStep: 0 };
  if (/^taxi-/.test(name)) return { name: 'taxi', fields: TAXI, itemStep: 0 };
  return { name: 'digital', fields: DIGITAL, itemStep: 5.0, scenario: SCENARIO[scenarioName(variantKey)] || null };
}

function roundMillimeter(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function coordinateFor(input = {}) {
  const profile = profileFor(input);
  const match = String(input.fieldPath || '').match(/^items\.(\d+)\.(.+)$/);
  const itemIndex = match ? Number(match[1]) : 0;
  const lookupPath = match ? `items.0.${match[2]}` : String(input.fieldPath || '');
  const percent = profile.fields[lookupPath] || profile.scenario?.[lookupPath];
  if (!percent) return null;
  const page = input.page || {};
  const y = Number(percent[1]) + (itemIndex * Number(profile.itemStep || 0));
  const manual = MANUAL_OVERRIDES.overrides?.[input.templateKey]?.[input.variantKey]?.[input.fieldPath];
  if (manual) {
    return {
      coordinateUnit: 'mm',
      coordinateReviewStatus: REVIEW_STATUS,
      coordinateContractVersion: CONTRACT_VERSION,
      coordinateProfile: `${profile.name}:manual`,
      coordinateManualOverride: true,
      x: roundMillimeter(manual.x),
      y: roundMillimeter(manual.y),
      w: roundMillimeter(manual.w),
      h: roundMillimeter(manual.h)
    };
  }
  return {
    coordinateUnit: 'mm',
    coordinateReviewStatus: REVIEW_STATUS,
    coordinateContractVersion: CONTRACT_VERSION,
    coordinateProfile: profile.name,
    x: roundMillimeter(Number(percent[0]) / 100 * Number(page.width)),
    y: roundMillimeter(y / 100 * Number(page.height)),
    w: roundMillimeter(Number(percent[2]) / 100 * Number(page.width)),
    h: roundMillimeter(Number(percent[3]) / 100 * Number(page.height))
  };
}

module.exports = {
  CONTRACT_VERSION,
  REVIEW_STATUS,
  coordinateFor,
  profileFor
};
