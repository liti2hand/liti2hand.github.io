import fs from 'node:fs/promises';
import crypto from 'node:crypto';

const OUTPUT_PATH = new URL('../products-snapshot.json', import.meta.url);
const PROJECT_ID = 'liti2hand-website';
const SERVICE_ACCOUNT_JSON = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (!SERVICE_ACCOUNT_JSON) {
  throw new Error(
    'Thiếu GitHub Actions secret FIREBASE_SERVICE_ACCOUNT_JSON. ' +
    'Hãy thêm JSON khóa Service Account có quyền đọc Firestore.'
  );
}

let serviceAccount;
try {
  serviceAccount = JSON.parse(SERVICE_ACCOUNT_JSON);
} catch {
  throw new Error('Secret FIREBASE_SERVICE_ACCOUNT_JSON không phải JSON hợp lệ.');
}

if (!serviceAccount.client_email || !serviceAccount.private_key) {
  throw new Error('Service Account JSON thiếu client_email hoặc private_key.');
}

function base64Url(value) {
  return Buffer.from(value).toString('base64url');
}

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsignedToken = header + '.' + claim;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedToken);
  signer.end();
  const signature = signer.sign(serviceAccount.private_key).toString('base64url');
  const assertion = unsignedToken + '.' + signature;

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  if (!response.ok) {
    throw new Error('Không lấy được Google access token: HTTP ' + response.status + ' ' + await response.text());
  }
  const data = await response.json();
  return data.access_token;
}

function decodeValue(value) {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('referenceValue' in value) return value.referenceValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields || {});
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('bytesValue' in value) return value.bytesValue;
  return null;
}

function decodeFields(fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, decodeValue(value)])
  );
}

async function fetchWithRetry(url, options, label) {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(url, options);
    if (response.ok) return response;

    const detail = await response.text();
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === maxAttempts) {
      throw new Error(label + ' trả về HTTP ' + response.status + ': ' + detail);
    }

    const delay = Math.min(30000, 1500 * (2 ** (attempt - 1)));
    console.warn(label + ': HTTP ' + response.status + ', thử lại sau ' + delay + 'ms (' + attempt + '/' + maxAttempts + ').');
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new Error(label + ': hết số lần thử lại.');
}

const accessToken = await getAccessToken();
const baseUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/shoes`;
const allProducts = [];
let pageToken = '';

do {
  const url = new URL(baseUrl);
  url.searchParams.set('pageSize', '1000');
  if (pageToken) url.searchParams.set('pageToken', pageToken);

  const response = await fetchWithRetry(url, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + accessToken }
  }, 'Firestore');

  const data = await response.json();
  for (const document of data.documents || []) {
    const id = document.name.split('/').pop();
    allProducts.push({ id, ...decodeFields(document.fields || {}) });
  }
  pageToken = data.nextPageToken || '';
} while (pageToken);

const publicProducts = allProducts
  .filter((product) =>
    product.status !== 'sold' &&
    product.isHidden !== true &&
    product.stockHidden !== true
  )
  .sort((a, b) => {
    const dateA = Date.parse(a.createdAt || '') || 0;
    const dateB = Date.parse(b.createdAt || '') || 0;
    return dateB - dateA;
  })
  .map((product) => ({
    id: product.id,
    productCode: product.productCode || '',
    name: product.name || '',
    brand: product.brand || '',
    price: Number(product.price ?? product.sellingPrice ?? 0),
    sellingPrice: Number(product.sellingPrice ?? product.price ?? 0),
    sizes: Array.isArray(product.sizes) ? product.sizes : [],
    condition: product.condition === 'new' ? 'new' : 'used',
    imageUrl: product.imageUrl || '',
    imageUrls: Array.isArray(product.imageUrls) ? product.imageUrls : [],
    status: product.status || 'available',
    isHidden: false,
    stockHidden: false,
    stockQuantity: Number(product.stockQuantity ?? 1),
    note: product.note || ''
  }));

const snapshot = {
  generatedAt: new Date().toISOString(),
  count: publicProducts.length,
  products: publicProducts
};

await fs.writeFile(OUTPUT_PATH, JSON.stringify(snapshot));
console.log(`Đã tạo products-snapshot.json với ${publicProducts.length} sản phẩm công khai.`);
