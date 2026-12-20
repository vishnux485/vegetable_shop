var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// netlify/functions/cloudinary-sign-payment-proof.ts
var cloudinary_sign_payment_proof_exports = {};
__export(cloudinary_sign_payment_proof_exports, {
  config: () => config,
  default: () => handler
});
module.exports = __toCommonJS(cloudinary_sign_payment_proof_exports);

// server/cloudinary.ts
var import_crypto = __toESM(require("crypto"), 1);
var import_auth2 = require("firebase-admin/auth");

// server/adminRegistration.ts
var import_fs = __toESM(require("fs"), 1);
var import_path = __toESM(require("path"), 1);
var import_app = require("firebase-admin/app");
var import_auth = require("firebase-admin/auth");
var import_firestore = require("firebase-admin/firestore");
var RATE_LIMIT_WINDOW_MS = 15 * 60 * 1e3;
function readAppletConfig() {
  const candidates = [
    import_path.default.resolve(process.cwd(), "firebase-applet-config.json"),
    import_path.default.resolve(process.cwd(), "..", "firebase-applet-config.json")
  ];
  for (const candidate of candidates) {
    try {
      if (import_fs.default.existsSync(candidate)) {
        const raw = import_fs.default.readFileSync(candidate, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return parsed;
        }
      }
    } catch {
    }
  }
  return {};
}
function getResolvedProjectInfo() {
  const fileConfig = readAppletConfig();
  const projectId = (process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || fileConfig.projectId || "").trim();
  const firestoreDatabaseId = (process.env.FIREBASE_FIRESTORE_DATABASE_ID || fileConfig.firestoreDatabaseId || "").trim();
  return { projectId, firestoreDatabaseId };
}
function getAdminApp() {
  const { projectId, firestoreDatabaseId } = getResolvedProjectInfo();
  if (!projectId) {
    throw new Error("FIREBASE_PROJECT_ID is not configured on the server.");
  }
  if ((0, import_app.getApps)().length > 0) {
    return { app: (0, import_app.getApp)(), firestoreDatabaseId, projectId };
  }
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || "").trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY || "";
  const privateKey = rawPrivateKey.replace(/\\n/g, "\n").trim();
  if (clientEmail && privateKey) {
    const app2 = (0, import_app.initializeApp)({
      credential: (0, import_app.cert)({
        projectId,
        clientEmail,
        privateKey
      }),
      projectId
    });
    return { app: app2, firestoreDatabaseId, projectId };
  }
  const app = (0, import_app.initializeApp)({ projectId });
  return { app, firestoreDatabaseId, projectId };
}
function getNamedFirestore(app, firestoreDatabaseId) {
  if (firestoreDatabaseId && firestoreDatabaseId !== "(default)") {
    return (0, import_firestore.getFirestore)(app, firestoreDatabaseId);
  }
  return (0, import_firestore.getFirestore)(app);
}

// server/cloudinary.ts
var PAYMENT_PROOFS_FOLDER = "fresh-harvest/payment-proofs";
var ALLOWED_MIME_TYPES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp"
]);
var ALLOWED_EXTENSIONS = /* @__PURE__ */ new Set(["jpg", "jpeg", "png", "webp"]);
var MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024;
var ALLOWED_FORMATS_PARAM = "jpg,jpeg,png,webp";
var DEFAULT_ADMIN_EMAIL = "admin@mail.com";
var BOOTSTRAPPED_ADMIN_EMAIL = "vishnux485@gmail.com";
var SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
function getCloudinaryConfig() {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) {
    return null;
  }
  return { cloudName, apiKey, apiSecret };
}
function signCloudinaryParams(params, apiSecret) {
  const sorted = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join("&");
  return import_crypto.default.createHash("sha1").update(`${sorted}${apiSecret}`, "utf8").digest("hex");
}
function extractBearerToken(authHeader) {
  if (!authHeader || typeof authHeader !== "string") return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
async function verifyAuthenticatedCaller(authHeader) {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: "Authentication required. Please sign in.", code: "UNAUTHENTICATED" }
      }
    };
  }
  let app;
  let firestoreDatabaseId = "";
  try {
    const initialized = getAdminApp();
    app = initialized.app;
    firestoreDatabaseId = initialized.firestoreDatabaseId;
  } catch (err) {
    console.error("[Cloudinary] Firebase Admin init failed:", err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      result: {
        status: 503,
        body: {
          error: "Server authentication is not configured yet.",
          code: "AUTH_NOT_CONFIGURED"
        }
      }
    };
  }
  let decoded;
  try {
    decoded = await (0, import_auth2.getAuth)(app).verifyIdToken(token);
  } catch {
    return {
      ok: false,
      result: {
        status: 401,
        body: { error: "Invalid or expired authentication token. Please sign in again.", code: "INVALID_TOKEN" }
      }
    };
  }
  const emailLower = (decoded.email || "").toLowerCase();
  const isClaimAdmin = decoded.role === "admin" || decoded.admin === true || decoded.email_verified === true && (emailLower === DEFAULT_ADMIN_EMAIL || emailLower === BOOTSTRAPPED_ADMIN_EMAIL);
  return {
    ok: true,
    caller: {
      uid: decoded.uid,
      email: emailLower,
      emailVerified: decoded.email_verified === true,
      isClaimAdmin,
      app,
      firestoreDatabaseId
    }
  };
}
function validateImageMetadata(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      ok: false,
      result: { status: 400, body: { error: "Invalid JSON request body.", code: "INVALID_BODY" } }
    };
  }
  const body = input;
  const mimeType = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
  const fileSize = typeof body.fileSize === "number" ? body.fileSize : Number(body.fileSize);
  const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return {
      ok: false,
      result: {
        status: 400,
        body: {
          error: "Unsupported image format. Only JPG, JPEG, PNG, and WEBP images are allowed.",
          code: "INVALID_FILE_TYPE"
        }
      }
    };
  }
  if (fileName) {
    const ext = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() || "" : "";
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      return {
        ok: false,
        result: {
          status: 400,
          body: {
            error: "Unsupported file extension. Only .jpg, .jpeg, .png, and .webp are allowed.",
            code: "INVALID_FILE_EXTENSION"
          }
        }
      };
    }
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_FILE_SIZE_BYTES) {
    return {
      ok: false,
      result: {
        status: 400,
        body: {
          error: "Image size must be greater than 0 bytes and no larger than 5 MB.",
          code: "FILE_TOO_LARGE"
        }
      }
    };
  }
  return { ok: true };
}
async function handleCloudinarySignPaymentProof(authHeader, rawBody) {
  const auth = await verifyAuthenticatedCaller(authHeader);
  if (!auth.ok) return auth.result;
  const cloud = getCloudinaryConfig();
  if (!cloud) {
    return {
      status: 503,
      body: {
        error: "Cloudinary is not configured on the server. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in Netlify environment variables.",
        code: "CLOUDINARY_NOT_CONFIGURED"
      }
    };
  }
  const fileCheck = validateImageMetadata(rawBody);
  if (!fileCheck.ok) return fileCheck.result;
  const body = rawBody;
  const orderType = typeof body.orderType === "string" ? body.orderType.trim() : "";
  const orderInternalId = typeof body.orderInternalId === "string" ? body.orderInternalId.trim() : "";
  if (orderType !== "normal_order" && orderType !== "pre_order_full") {
    return {
      status: 400,
      body: { error: "Invalid order type for payment proof upload.", code: "INVALID_ORDER_TYPE" }
    };
  }
  if (!SAFE_DOC_ID_REGEX.test(orderInternalId)) {
    return {
      status: 400,
      body: { error: "Invalid order ID for payment proof upload.", code: "INVALID_ORDER_ID" }
    };
  }
  const db = getNamedFirestore(auth.caller.app, auth.caller.firestoreDatabaseId);
  try {
    const shopkeeperSnap = await db.collection("shopkeepers").doc(auth.caller.uid).get();
    if (shopkeeperSnap.exists) {
      return {
        status: 403,
        body: {
          error: "Shopkeeper accounts are not allowed to upload customer payment proofs.",
          code: "FORBIDDEN_ROLE"
        }
      };
    }
    const colName = orderType === "normal_order" ? "orders" : "preOrders";
    const orderSnap = await db.collection(colName).doc(orderInternalId).get();
    if (!orderSnap.exists) {
      return {
        status: 404,
        body: { error: "Order record not found. Please refresh and try again.", code: "ORDER_NOT_FOUND" }
      };
    }
    const orderData = orderSnap.data() || {};
    const ownerUid = typeof orderData.customerUid === "string" ? orderData.customerUid : "";
    if (!ownerUid || ownerUid !== auth.caller.uid) {
      return {
        status: 403,
        body: {
          error: "You can only upload payment proof for your own orders.",
          code: "FORBIDDEN_OWNER"
        }
      };
    }
    const paymentMethod = typeof orderData.paymentMethod === "string" ? orderData.paymentMethod : "";
    if (paymentMethod === "cod") {
      return {
        status: 400,
        body: {
          error: "Cash on Delivery orders do not accept UPI payment proof uploads.",
          code: "INVALID_PAYMENT_METHOD"
        }
      };
    }
    if (orderData.paymentVerified === true) {
      return {
        status: 409,
        body: {
          error: "Payment for this order is already verified.",
          code: "ALREADY_VERIFIED"
        }
      };
    }
    const statusField = orderType === "normal_order" ? "orderStatus" : "preOrderStatus";
    const currentStatus = typeof orderData[statusField] === "string" ? orderData[statusField] : "";
    if (currentStatus === "Cancelled" || currentStatus === "Delivered" || currentStatus === "Completed") {
      return {
        status: 409,
        body: {
          error: `Payment proof cannot be uploaded when order status is ${currentStatus}.`,
          code: "INVALID_ORDER_STATUS"
        }
      };
    }
  } catch (err) {
    console.error("[Cloudinary] Order ownership check failed:", err instanceof Error ? err.message : String(err));
    return {
      status: 500,
      body: {
        error: "Could not verify order ownership against Firestore.",
        code: "ORDER_CHECK_FAILED"
      }
    };
  }
  const publicIdLeaf = `prf_${Date.now()}_${import_crypto.default.randomBytes(6).toString("hex")}`;
  const timestamp = Math.floor(Date.now() / 1e3);
  const paramsToSign = {
    allowed_formats: ALLOWED_FORMATS_PARAM,
    folder: PAYMENT_PROOFS_FOLDER,
    public_id: publicIdLeaf,
    timestamp,
    type: "authenticated"
  };
  const signature = signCloudinaryParams(paramsToSign, cloud.apiSecret);
  return {
    status: 200,
    body: {
      cloudName: cloud.cloudName,
      apiKey: cloud.apiKey,
      timestamp,
      signature,
      folder: PAYMENT_PROOFS_FOLDER,
      publicId: publicIdLeaf,
      fullPublicId: `${PAYMENT_PROOFS_FOLDER}/${publicIdLeaf}`,
      type: "authenticated",
      resourceType: "image",
      allowedFormats: ALLOWED_FORMATS_PARAM,
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES
    }
  };
}

// netlify/functions/cloudinary-sign-payment-proof.ts
var MAX_BODY_BYTES = 4096;
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
async function handler(req) {
  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed. Use POST.", code: "METHOD_NOT_ALLOWED" });
  }
  let parsedBody;
  try {
    const rawText = await req.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: "Request payload is too large.", code: "PAYLOAD_TOO_LARGE" });
    }
    parsedBody = JSON.parse(rawText);
  } catch {
    return jsonResponse(400, { error: "Invalid JSON request body.", code: "INVALID_JSON" });
  }
  const result = await handleCloudinarySignPaymentProof(
    req.headers.get("authorization"),
    parsedBody
  );
  return jsonResponse(result.status, result.body);
}
var config = {
  path: "/api/cloudinary/sign-payment-proof"
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  config
});
