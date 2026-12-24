import fs from 'node:fs/promises';

const INDEX_PATH = new URL('../index.html', import.meta.url);
const OUTPUT_PATH = new URL('../products-snapshot.json', import.meta.url);
const PROJECT_ID = 'liti2hand-website';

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

const html = await fs.readFile(INDEX_PATH, 'utf8');
const apiKeyMatch = html.match(/apiKey:\s*["']([^"']+)["']/);
if (!apiKeyMatch) throw new Error('Không tìm thấy Firebase apiKey trong index.html.');
const apiKey = apiKeyMatch[1];

const baseUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/shoes`;
const allProducts = [];
let pageToken = '';

do {
  const url = new URL(baseUrl);
  url.searchParams.set('key', apiKey);
  url.searchParams.set('pageSize', '1000');
  if (pageToken) url.searchParams.set('pageToken', pageToken);

  const response = await fetch(url);
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Firestore trả về HTTP ${response.status}: ${detail}`);
  }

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
