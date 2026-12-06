import assert from "assert";
import {
  ProductFormSchema,
  CategoryFormSchema,
  ShipmentStatusSchema,
  ShippingAddressSnapshotSchema,
  ShippingRateRequestSchema,
  ShipmentStatusEnum,
  CreateCodOrderSchema,
  GatewayHealthResponseSchema,
  GatewayErrorResponseSchema,
  GATEWAY_HEADERS,
  DEFAULT_INTERNAL_SECRET,
  validateInternalServiceSecret,
  AdminUpdateUserStatusSchema,
  UserDetailResponseSchema,
  AssessRiskRequestSchema,
  AssessRiskResponseSchema,
  ReviewFraudCaseSchema,
  FraudRuleSchema,
  FRAUD_TOPICS,
  ProductViewedSchema,
  ANALYTICS_TOPICS,
} from "../src/index.js";

async function runSchemaTests() {
  console.log("=== Domain Contracts & Zod Schemas SQA Test Suite ===\n");

  // 1. ProductFormSchema Valid Case
  console.log("1. Testing ProductFormSchema Valid Case...");
  const validProduct = {
    name: "Classic Linen Shirt",
    shortDescription: "Breathable pure linen shirt for summer",
    description:
      "Detailed description of the linen shirt with washing instructions.",
    price: 3499,
    categorySlug: "shirts",
    sizes: ["m", "l", "xl"],
    colors: ["blue", "white"],
    images: {
      blue: "https://example.com/images/blue.jpg",
      white: "https://example.com/images/white.jpg",
    },
  };
  const parsedProduct = ProductFormSchema.safeParse(validProduct);
  assert.equal(
    parsedProduct.success,
    true,
    "Valid product payload should parse successfully",
  );
  console.log("✓ Valid ProductFormSchema successfully parsed");

  // 2. ProductFormSchema Validation Errors
  console.log("2. Testing ProductFormSchema Validation Invariants...");

  // A. Missing image for selected color
  const missingColorImageProduct = {
    ...validProduct,
    colors: ["blue", "white", "red"], // 'red' has no image in images map
  };
  const missingImgResult = ProductFormSchema.safeParse(
    missingColorImageProduct,
  );
  assert.equal(
    missingImgResult.success,
    false,
    "Product missing image for selected color must fail",
  );
  assert.match(
    missingImgResult.error?.issues[0]?.message || "",
    /Image is required for each selected color/,
    "Expected error message for missing color image",
  );

  // B. Price <= 0
  const zeroPriceProduct = { ...validProduct, price: 0 };
  const zeroPriceResult = ProductFormSchema.safeParse(zeroPriceProduct);
  assert.equal(
    zeroPriceResult.success,
    false,
    "Product with price 0 must fail",
  );

  // C. Short description exceeding 60 characters
  const longDescProduct = {
    ...validProduct,
    shortDescription:
      "This short description exceeds the maximum sixty character length limit by far!",
  };
  const longDescResult = ProductFormSchema.safeParse(longDescProduct);
  assert.equal(
    longDescResult.success,
    false,
    "Short description > 60 chars must fail",
  );

  // D. Empty size array
  const noSizeProduct = { ...validProduct, sizes: [] };
  const noSizeResult = ProductFormSchema.safeParse(noSizeProduct);
  assert.equal(noSizeResult.success, false, "Product with no sizes must fail");
  console.log("✓ ProductFormSchema boundary invariants strictly enforced");

  // 3. CategoryFormSchema Validation
  console.log("3. Testing CategoryFormSchema...");
  const validCategory = { name: "Kurtas", slug: "kurtas" };
  const parsedCategory = CategoryFormSchema.safeParse(validCategory);
  assert.equal(parsedCategory.success, true);

  const emptyCategorySlug = { name: "Kurtas", slug: "" };
  assert.equal(CategoryFormSchema.safeParse(emptyCategorySlug).success, false);
  console.log("✓ CategoryFormSchema verified");

  // 4. ShipmentStatus State Machine
  console.log("4. Testing ShipmentStatusSchema State Machine...");
  for (const status of ShipmentStatusEnum) {
    const parseResult = ShipmentStatusSchema.safeParse(status);
    assert.equal(
      parseResult.success,
      true,
      `Status '${status}' should be a valid shipment status`,
    );
  }
  const invalidStatusResult = ShipmentStatusSchema.safeParse("UNKNOWN_STATE");
  assert.equal(
    invalidStatusResult.success,
    false,
    "Unknown shipment status must be rejected",
  );
  console.log("✓ ShipmentStatusSchema all 11 lifecycle statuses verified");

  // 5. ShippingAddressSnapshotSchema
  console.log("5. Testing ShippingAddressSnapshotSchema...");
  const validAddress = {
    fullName: "Ayesha Khan",
    phone: "+923001234567",
    addressLine1: "House 10, St 5, F-7/2",
    city: "Islamabad",
    postalCode: "44000",
  };
  const parsedAddress = ShippingAddressSnapshotSchema.safeParse(validAddress);
  assert.equal(parsedAddress.success, true);
  if (parsedAddress.success) {
    assert.equal(
      parsedAddress.data.country,
      "PK",
      "Default country should be PK",
    );
  }

  // Missing phone number
  const noPhoneAddress = { ...validAddress, phone: "" };
  assert.equal(
    ShippingAddressSnapshotSchema.safeParse(noPhoneAddress).success,
    false,
  );
  console.log("✓ ShippingAddressSnapshotSchema verified");

  // 6. ShippingRateRequestSchema
  console.log("6. Testing ShippingRateRequestSchema...");
  const validRateReq = {
    city: "Lahore",
    weight: 2.0,
    items: [{ productId: "p1", quantity: 2, weight: 1.0, price: 2000 }],
    isCod: true,
  };
  const parsedRateReq = ShippingRateRequestSchema.safeParse(validRateReq);
  assert.equal(parsedRateReq.success, true);

  // Negative quantity must be rejected
  const invalidRateReq = {
    city: "Lahore",
    items: [{ productId: "p1", quantity: -1 }],
  };
  assert.equal(
    ShippingRateRequestSchema.safeParse(invalidRateReq).success,
    false,
  );
  console.log(
    "✓ ShippingRateRequestSchema positive integer quantities verified",
  );

  // 7. CreateCodOrderSchema pricing invariants (regression: price integrity)
  console.log("7. Testing CreateCodOrderSchema pricing invariants...");
  const validCodOrder = {
    email: "buyer@example.com",
    amount: 350030,
    shippingRateAmount: 20000,
    codFee: 3000,
    shippingAddress: {
      fullName: "Ayesha Khan",
      phone: "+923001234567",
      addressLine1: "House 10, St 5",
      city: "Lahore",
      postalCode: "54000",
      country: "PK",
    },
    products: [{ productId: 42, quantity: 1, price: 349900 }],
  };
  const parsedCod = CreateCodOrderSchema.safeParse(validCodOrder);
  assert.equal(parsedCod.success, true, "Valid COD order should parse");
  if (parsedCod.success) {
    assert.equal(
      parsedCod.data.discountTotal,
      0,
      "discountTotal defaults to 0",
    );
    assert.equal(parsedCod.data.taxTotal, 0, "taxTotal defaults to 0");
  }

  // Non-integer amounts must fail (paisa contract)
  assert.equal(
    CreateCodOrderSchema.safeParse({ ...validCodOrder, amount: 3500.5 })
      .success,
    false,
    "Fractional paisa amount must be rejected",
  );

  // Products without a server product id must fail
  assert.equal(
    CreateCodOrderSchema.safeParse({
      ...validCodOrder,
      products: [{ quantity: 1, price: 349900 }],
    }).success,
    false,
    "COD product without productId must be rejected",
  );
  assert.equal(
    CreateCodOrderSchema.safeParse({
      ...validCodOrder,
      products: [{ productId: 0, quantity: 1 }],
    }).success,
    false,
    "Non-positive productId must be rejected",
  );
  console.log("✓ CreateCodOrderSchema paisa + productId invariants verified");

  // 10. Gateway Contracts
  console.log("10. Testing Gateway Contracts & Headers...");
  const validHealth = {
    status: "ready",
    service: "api-gateway",
    timestamp: new Date().toISOString(),
  };
  const parsedHealth = GatewayHealthResponseSchema.safeParse(validHealth);
  assert.equal(
    parsedHealth.success,
    true,
    "GatewayHealthResponseSchema should parse valid payload",
  );

  const invalidHealth = {
    status: "running",
    service: "api-gateway",
    timestamp: "invalid",
  };
  assert.equal(
    GatewayHealthResponseSchema.safeParse(invalidHealth).success,
    false,
    "GatewayHealthResponseSchema must reject unknown status",
  );

  const validError = {
    message: "Service Unavailable",
    statusCode: 503,
    code: "GATEWAY_TIMEOUT",
    requestId: "req-12345",
  };
  const parsedError = GatewayErrorResponseSchema.safeParse(validError);
  assert.equal(
    parsedError.success,
    true,
    "GatewayErrorResponseSchema should parse valid payload",
  );

  assert.equal(GATEWAY_HEADERS.REQUEST_ID, "x-request-id");
  assert.equal(GATEWAY_HEADERS.INTERNAL_SECRET, "x-internal-secret");
  assert.equal(GATEWAY_HEADERS.IS_SUPER_ADMIN, "x-user-is-super-admin");
  assert.equal(GATEWAY_HEADERS.IS_SELLER, "x-user-is-seller");
  assert.equal(GATEWAY_HEADERS.CAN_MANAGE_SELLERS, "x-user-can-manage-sellers");
  assert.equal(GATEWAY_HEADERS.FORCE_PRIMARY, "x-force-primary");
  assert.equal(GATEWAY_HEADERS.READ_YOUR_WRITES, "x-read-your-writes");
  assert.equal(GATEWAY_HEADERS.CLIENT_SESSION_ID, "x-session-id");

  // SEC-03 Internal Secret Production Fail-Closed Tests
  assert.doesNotThrow(() => {
    validateInternalServiceSecret(
      DEFAULT_INTERNAL_SECRET,
      "development",
      "test-service",
    );
  }, "Development mode must allow placeholder secret");

  assert.throws(
    () => {
      validateInternalServiceSecret(
        DEFAULT_INTERNAL_SECRET,
        "production",
        "test-service",
      );
    },
    /FATAL: In production, INTERNAL_SERVICE_SECRET must be configured/,
    "Production must reject default placeholder secret",
  );

  assert.throws(
    () => {
      validateInternalServiceSecret("", "production", "test-service");
    },
    /FATAL: In production, INTERNAL_SERVICE_SECRET must be configured/,
    "Production must reject empty secret",
  );

  assert.throws(
    () => {
      validateInternalServiceSecret(
        "short-secret",
        "production",
        "test-service",
      );
    },
    /FATAL: In production, INTERNAL_SERVICE_SECRET must be configured/,
    "Production must reject short secret (<16 chars)",
  );

  assert.doesNotThrow(() => {
    validateInternalServiceSecret(
      "super-secret-random-prod-key-12345678",
      "production",
      "test-service",
    );
  }, "Production must allow strong random secret");

  const {
    SystemSettingsSchema,
    UpdateSystemSettingsSchema,
    AdminDelegationSchema,
    GrantDelegationSchema,
  } = await import("../src/index.js");
  const validSysSettings = {
    id: "marketplace",
    isSellerEnabled: true,
    updatedAt: new Date().toISOString(),
    updatedBy: "user_super_admin",
  };
  assert.equal(SystemSettingsSchema.safeParse(validSysSettings).success, true);
  assert.equal(
    UpdateSystemSettingsSchema.safeParse({ isSellerEnabled: false }).success,
    true,
  );
  assert.equal(
    UpdateSystemSettingsSchema.safeParse({ isSellerEnabled: "invalid" })
      .success,
    false,
  );

  const validDelegation = {
    id: "del_1",
    adminUserId: "user_admin_123",
    permission: "manage_sellers",
    grantedByUserId: "user_super_admin",
    createdAt: new Date().toISOString(),
  };
  assert.equal(AdminDelegationSchema.safeParse(validDelegation).success, true);
  assert.equal(
    GrantDelegationSchema.safeParse({ adminUserId: "user_admin_123" }).success,
    true,
  );
  assert.equal(
    GrantDelegationSchema.safeParse({ adminUserId: "" }).success,
    false,
  );
  console.log(
    "✓ Gateway schemas, header contracts, and SystemSettings/Delegation schemas verified",
  );

  // 10. Tax Domain Schemas
  console.log("10. Testing Tax Domain Schemas...");
  const {
    TaxQuoteRequestSchema,
    TaxCalculationResponseSchema,
    TaxReturnQuoteRequestSchema,
    CreateTaxRuleSchema,
  } = await import("../src/index.js");

  const validTaxQuoteReq = {
    currency: "USD",
    destinationAddress: {
      country: "US",
      region: "CA",
      city: "Los Angeles",
      postalCode: "90001",
    },
    lines: [
      {
        lineId: "line_1",
        productId: "prod_123",
        categoryCode: "clothing",
        quantity: 2,
        unitPrice: "50.00",
        amount: "100.00",
        discountAmount: "10.00",
      },
    ],
  };
  const parsedQuoteReq = TaxQuoteRequestSchema.safeParse(validTaxQuoteReq);
  assert.equal(
    parsedQuoteReq.success,
    true,
    "Valid tax quote request should parse",
  );

  const validTaxCalcResp = {
    calculationId: "tax_calc_123",
    currency: "USD",
    subtotal: "90.00",
    taxTotal: "7.43",
    total: "97.43",
    lines: [
      {
        lineId: "line_1",
        taxableAmount: "90.00",
        taxAmount: "7.43",
        rate: "0.0825",
        jurisdictionCode: "US-CA",
        isInclusive: false,
        breakdown: [
          {
            jurisdictionCode: "US-CA",
            jurisdictionName: "California State Tax",
            jurisdictionType: "region",
            rate: "0.0600",
            taxAmount: "5.40",
          },
          {
            jurisdictionCode: "US-CA-LA",
            jurisdictionName: "Los Angeles County Tax",
            jurisdictionType: "municipality",
            rate: "0.0225",
            taxAmount: "2.03",
          },
        ],
      },
    ],
    ruleVersion: "2026-10",
    provider: "standard",
    isExempt: false,
    calculatedAt: new Date().toISOString(),
  };
  const parsedCalcResp =
    TaxCalculationResponseSchema.safeParse(validTaxCalcResp);
  assert.equal(
    parsedCalcResp.success,
    true,
    "Valid tax calculation response should parse",
  );

  const validReturnReq = {
    originalCalculationId: "tax_calc_123",
    returnedLines: [
      {
        lineId: "line_1",
        quantity: 1,
        returnAmount: "45.00",
      },
    ],
  };
  assert.equal(
    TaxReturnQuoteRequestSchema.safeParse(validReturnReq).success,
    true,
  );

  const validRule = {
    jurisdictionId: "jur_ca",
    categoryId: "cat_std",
    rate: "0.0825",
    isInclusive: false,
    priority: 1,
    effectiveFrom: new Date().toISOString(),
    version: "2026-10",
    calculationMethod: "percentage",
    isActive: true,
  };
  assert.equal(CreateTaxRuleSchema.safeParse(validRule).success, true);
  console.log(
    "✓ Tax schemas (Quote, CalcResponse, ReturnQuote, Rules) verified",
  );

  // 11. User isSeller Domain Contracts & Admin Schemas
  console.log("11. Testing User isSeller Domain Contracts & Admin Schemas...");
  // A. AdminUpdateUserStatusSchema valid cases
  const validStatusOnly = AdminUpdateUserStatusSchema.safeParse({
    status: "ACTIVE",
  });
  assert.equal(validStatusOnly.success, true);

  const validSellerOnly = AdminUpdateUserStatusSchema.safeParse({
    isSeller: true,
  });
  assert.equal(validSellerOnly.success, true);
  if (validSellerOnly.success) {
    assert.equal(validSellerOnly.data.isSeller, true);
  }

  const validStatusAndSeller = AdminUpdateUserStatusSchema.safeParse({
    status: "SUSPENDED",
    isSeller: false,
  });
  assert.equal(validStatusAndSeller.success, true);

  // B. Invariant: invalid non-boolean isSeller must be rejected
  const invalidSellerType = AdminUpdateUserStatusSchema.safeParse({
    isSeller: "true",
  });
  assert.equal(
    invalidSellerType.success,
    false,
    "String isSeller must be rejected",
  );

  // C. UserDetailResponseSchema default and explicit isSeller
  const minimalUser = {
    id: "usr_123",
    authUserId: "auth_123",
    email: "seller@larekmart.com",
    phone: null,
    status: "ACTIVE",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const parsedDefault = UserDetailResponseSchema.safeParse(minimalUser);
  assert.equal(parsedDefault.success, true);
  if (parsedDefault.success) {
    assert.equal(
      parsedDefault.data.isSeller,
      false,
      "Default isSeller must be false",
    );
  }

  const verifiedSellerUser = {
    ...minimalUser,
    isSeller: true,
  };
  const parsedSeller = UserDetailResponseSchema.safeParse(verifiedSellerUser);
  assert.equal(parsedSeller.success, true);
  if (parsedSeller.success) {
    assert.equal(
      parsedSeller.data.isSeller,
      true,
      "Explicit isSeller must be preserved as true",
    );
  }
  console.log(
    "✓ User isSeller contracts, default values, and admin status schemas verified",
  );

  // 15. Fraud & Risk Scoring Contracts
  console.log("15. Testing Fraud & Risk Scoring Domain Contracts...");
  const validRiskReq = {
    workflow: "ORDER",
    entityId: "ord_test_contract_01",
    entityType: "ORDER",
    userId: "usr_buyer_999",
    amount: 12500,
    currency: "PKR",
    ipAddress: "192.168.1.1",
    deviceFingerprint: "dfp_abc_xyz",
    metadata: { source: "web_checkout" },
  };
  const parsedRiskReq = AssessRiskRequestSchema.safeParse(validRiskReq);
  assert.equal(
    parsedRiskReq.success,
    true,
    "Valid risk assessment request must parse",
  );

  // Invalid workflow must fail
  const invalidRiskReq = {
    ...validRiskReq,
    workflow: "UNKNOWN_WORKFLOW",
  };
  assert.equal(
    AssessRiskRequestSchema.safeParse(invalidRiskReq).success,
    false,
    "Invalid workflow enum must fail validation",
  );

  // ReviewFraudCaseSchema
  const validReview = {
    decision: "APPROVE",
    notes: "Verified identity via phone.",
    analystId: "analyst_1",
  };
  assert.equal(
    ReviewFraudCaseSchema.safeParse(validReview).success,
    true,
    "Valid fraud case review must parse",
  );

  // Kafka Topic Invariants
  assert.equal(FRAUD_TOPICS.ASSESSMENT_COMPLETED, "fraud.assessment.completed");
  assert.equal(FRAUD_TOPICS.RISK_DETECTED, "fraud.risk.detected");
  assert.equal(FRAUD_TOPICS.CASE_CREATED, "fraud.case.created");
  assert.equal(FRAUD_TOPICS.CASE_RESOLVED, "fraud.case.resolved");

  console.log(
    "✓ Fraud & Risk Scoring domain contracts and Kafka topics verified",
  );

  // 16. ProductViewed Kafka Event Contract
  console.log("16. Testing ProductViewedSchema & ANALYTICS_TOPICS...");
  assert.equal(ANALYTICS_TOPICS.PRODUCT_VIEWED, "product.viewed");
  const validProductView = {
    productId: "prod_123",
    userId: "usr_456",
    visitorId: "vis_789",
    sessionId: "sess_abc",
    entityType: "product" as const,
    day: "2026-12-06",
    source: "search",
    viewedAt: "2026-12-06T18:53:16Z",
  };
  assert.equal(
    ProductViewedSchema.safeParse(validProductView).success,
    true,
    "Valid ProductViewedPayload must parse",
  );
  assert.equal(
    ProductViewedSchema.safeParse({
      productId: 42,
      viewedAt: "2026-12-06T18:53:16Z",
    }).success,
    true,
    "Numeric productId ProductViewedPayload must parse",
  );
  assert.equal(
    ProductViewedSchema.safeParse({
      productId: "",
      viewedAt: "2026-12-06T18:53:16Z",
    }).success,
    false,
    "Empty productId must fail ProductViewedSchema validation",
  );
  console.log("✓ ProductViewedSchema and ANALYTICS_TOPICS verified");

  console.log("\n=======================================================");
  console.log(" All Domain Schema SQA Test Cases Passed Successfully! ");
  console.log("=======================================================\n");
}

runSchemaTests().catch((err) => {
  console.error("Schema test failed:", err);
  process.exit(1);
});
