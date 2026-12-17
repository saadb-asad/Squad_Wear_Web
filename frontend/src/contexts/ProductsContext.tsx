import { createContext, useContext, useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { mockProducts } from '../data/mockData';
import type { Product } from '../data/mockData';
import { API_BASE_URL } from '../config';

interface ProductsContextType {
  products: Product[];
  loading: boolean;
  error: string | null;
}

const CACHE_KEY = 'squadwear_products_v1';

// The last catalog we loaded, so repeat visits render straight away while a fresh copy loads in the background.
const readCache = (): Product[] | null => {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
};

const ProductsContext = createContext<ProductsContextType | undefined>(undefined);

export const ProductsProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [cached] = useState(readCache);
  const [products, setProducts] = useState<Product[]>(cached ?? mockProducts);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // Drafts are only visible to a signed-in admin viewing with ?preview=true.
    const adminToken = (() => { try { return localStorage.getItem('squadwear_token'); } catch { return null; } })();
    const wantsPreview = window.location.search.includes('preview=true') && !!adminToken;
    const publicEndpoint = `${API_BASE_URL}/api/products`;
    const load = wantsPreview
      ? fetch(`${publicEndpoint}/preview`, { headers: { Authorization: `Bearer ${adminToken}` } })
          .then(res => (res.ok ? res : fetch(publicEndpoint)))
      : fetch(publicEndpoint);

    load
      .then(res => {
        if (!res.ok) throw new Error('Failed to load products');
        return res.json();
      })
      .then((data: Product[]) => {
        if (Array.isArray(data) && data.length > 0) {
          setProducts(data);
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(data));
          } catch {
            // storage full or unavailable: skip caching
          }
        }
      })
      .catch(err => {
        console.warn('Backend API unavailable, using fallback products:', err);
        setError(err.message);
      })
      .finally(() => setLoading(false));
  }, []);

  return (
    <ProductsContext.Provider value={{ products, loading, error }}>
      {children}
    </ProductsContext.Provider>
  );
};

export const useProducts = () => {
  const context = useContext(ProductsContext);
  if (context === undefined) {
    throw new Error('useProducts must be used within a ProductsProvider');
  }
  return context;
};
