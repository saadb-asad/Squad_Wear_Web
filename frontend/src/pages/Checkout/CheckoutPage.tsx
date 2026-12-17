import { useState } from 'react';
import { useCart, cartKey } from '../../contexts/CartContext';
import { useProducts } from '../../contexts/ProductsContext';
import { Link } from 'react-router-dom';
import { API_BASE_URL } from '../../config';
import { Button } from '../../components/ui/Button';
import { formatPrice } from '../../utils/format';


export const CheckoutPage = () => {
  const { items, removeFromCart, updateQuantity, clearCart, total } = useCart();
  const { products } = useProducts();
  const [isProcessing, setIsProcessing] = useState(false);
  const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', phone: '', address: '', city: '' });

  const setField = (field: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(prev => ({ ...prev, [field]: e.target.value }));

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (items.length === 0) return;
    setError(null);
    setIsProcessing(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/orders/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerName: form.name.trim(),
          customerEmail: form.email.trim(),
          shippingAddress: { line1: form.address.trim(), city: form.city.trim(), phone: form.phone.trim() },
          paymentMethod: 'cod',
          items: items.map(i => ({ productId: i.productId, name: i.size ? `${i.name} (${i.size})` : i.name, quantity: i.quantity })),
        }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.orderId) {
        clearCart();
        setPlacedOrderId(data.orderId);
      } else {
        setError(data?.error || 'Could not place your order. Please try again.');
      }
    } catch {
      setError('Network error. Please check your connection and try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const subtotal = total;
  const finalTotal = subtotal;

  // Get some recommendations for 'Complete the Kit'
  const recommendations = products.slice(0, 2);

  if (placedOrderId) {
    return (
      <main className="w-full max-w-max-width mx-auto px-margin-desktop py-24 text-center space-y-6">
        <span className="material-symbols-outlined text-6xl text-secondary">check_circle</span>
        <h1 className="font-headline-xl text-headline-xl text-on-surface">Order placed</h1>
        <p className="text-on-surface-variant">Your order <span className="font-bold text-on-surface">{placedOrderId}</span> is confirmed. Pay with cash when it arrives.</p>
        <Link to="/catalog" className="inline-block border border-outline rounded-xl px-8 py-3 font-label-md text-label-md text-secondary hover:bg-secondary hover:text-on-secondary transition-all">Continue Shopping</Link>
      </main>
    );
  }

  return (
    <main className="w-full max-w-max-width mx-auto px-margin-desktop space-y-12 py-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-gutter items-start">
        
        {/* Shopping Bag List */}
        <div className="lg:col-span-8 space-y-8">
          <h1 className="font-headline-xl text-headline-xl text-on-surface mb-8">Your Bag</h1>
          
          {items.length === 0 ? (
            <div className="border border-outline rounded-3xl p-12 text-center">
              <span className="material-symbols-outlined text-6xl text-on-surface-variant mb-4">shopping_bag</span>
              <h2 className="font-headline-md text-headline-md text-on-surface mb-4">Your bag is empty</h2>
              <Link to="/catalog">
                <button className="border border-outline rounded-xl px-8 py-3 font-label-md text-label-md text-secondary hover:bg-secondary hover:text-on-secondary transition-all">
                  Continue Shopping
                </button>
              </Link>
            </div>
          ) : (
            items.map(item => {
              const productInfo = products.find(p => p.id === item.productId);
              const lineKey = cartKey(item);
              
              return (
                <div key={lineKey} className="border border-outline rounded-2xl p-6 flex flex-col md:flex-row gap-6 items-center">
                  <div className="w-32 h-32 border border-outline rounded-xl overflow-hidden flex-shrink-0">
                    <img className="w-full h-full object-cover" data-alt={item.name} src={productInfo?.image || ''} loading="lazy" decoding="async"/>
                  </div>
                  <div className="flex-grow w-full">
                    <div className="flex justify-between items-start">
                      <div>
                        <Link to={`/catalog/${item.productId}`}>
                          <h3 className="font-headline-md text-headline-md text-on-surface hover:text-secondary transition-colors">{item.name}</h3>
                        </Link>
                        <p className="font-body-md text-body-md text-on-surface-variant mt-1">{item.size ? `Size: ${item.size}` : (productInfo?.subtitle || 'Standard')}</p>
                      </div>
                      <span className="font-headline-md text-headline-md text-secondary">{formatPrice(item.price * item.quantity)}</span>
                    </div>
                    
                    <div className="flex items-center justify-between mt-6">
                      <div className="flex items-center gap-4">
                        <div className="flex items-center border border-outline rounded-xl px-4 py-2">
                          <button
                            onClick={() => updateQuantity(lineKey, item.quantity - 1)}
                            className="border border-outline rounded-lg w-8 h-8 flex items-center justify-center hover:text-secondary"
                          >
                            <span className="material-symbols-outlined text-sm" data-icon="remove">remove</span>
                          </button>
                          <span className="px-6 font-label-md text-label-md">{item.quantity}</span>
                          <button
                            onClick={() => updateQuantity(lineKey, item.quantity + 1)}
                            className="border border-outline rounded-lg w-8 h-8 flex items-center justify-center hover:text-secondary"
                          >
                            <span className="material-symbols-outlined text-sm" data-icon="add">add</span>
                          </button>
                        </div>
                      </div>
                      <button 
                        onClick={() => removeFromCart(lineKey)}
                        className="flex items-center gap-2 text-on-error hover:text-error transition-colors p-2 rounded-lg"
                      >
                        <span className="material-symbols-outlined" data-icon="delete">delete</span>
                        <span className="font-label-md text-label-md">Remove</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {/* Suggested Items / Promotion */}
          <div className="mt-12">
            <h2 className="font-headline-md text-headline-md text-on-surface mb-6">Complete the Kit</h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
              {recommendations.map(rec => (
                <Link to={`/catalog/${rec.id}`} key={rec.id} className="border border-outline rounded-2xl p-4 group cursor-pointer block">
                  <div className="aspect-square border border-outline rounded-xl mb-3 overflow-hidden">
                    <img className="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500" data-alt={rec.name} src={rec.image} loading="lazy" decoding="async"/>
                  </div>
                  <p className="font-label-sm text-label-sm text-on-surface-variant truncate">{rec.name}</p>
                  <p className="font-label-md text-label-md text-on-surface">{formatPrice(rec.price)}</p>
                </Link>
              ))}
            </div>
          </div>
        </div>

        {/* Order Summary Sidebar */}
        <aside className="lg:col-span-4 lg:sticky lg:top-28">
          <div className="border border-outline rounded-3xl p-8 space-y-6">
            <h2 className="font-headline-md text-headline-md text-on-surface">Order Summary</h2>
            
            <div className="space-y-4">
              <div className="flex justify-between items-center">
                <span className="font-body-md text-body-md text-on-surface-variant">Subtotal</span>
                <span className="font-body-md text-body-md text-on-surface font-semibold">{formatPrice(subtotal)}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="font-body-md text-body-md text-on-surface-variant">Shipping</span>
                <span className="font-body-md text-body-md text-secondary font-semibold">FREE</span>
              </div>
            </div>
            
            <div className="h-px bg-outline-variant/30"></div>
            
            <div className="flex justify-between items-center">
              <span className="font-headline-md text-headline-md text-on-surface">Total</span>
              <span className="font-headline-md text-headline-md text-on-surface">{formatPrice(finalTotal)}</span>
            </div>
            
            <form onSubmit={handleCheckout} className="pt-4 space-y-3">
              <h3 className="font-label-md text-label-md text-on-surface uppercase tracking-wider">Delivery details</h3>
              {([['name', 'Full name', 'text'], ['phone', 'Phone', 'tel'], ['email', 'Email (optional)', 'email'], ['address', 'Street address', 'text'], ['city', 'City', 'text']] as const).map(([field, label, type]) => (
                <label key={field} className="block">
                  <span className="sr-only">{label}</span>
                  <input
                    className="w-full border border-outline rounded-xl px-4 py-3 bg-transparent font-body-md text-body-md outline-none focus:border-secondary"
                    placeholder={label}
                    aria-label={label}
                    type={type}
                    required={field !== 'email'}
                    value={form[field]}
                    onChange={setField(field)}
                  />
                </label>
              ))}
              <div className="border border-outline rounded-xl p-4 flex items-center gap-3">
                <span className="material-symbols-outlined text-secondary">payments</span>
                <div>
                  <p className="font-label-md text-label-md text-on-surface">Cash on Delivery</p>
                  <p className="font-label-sm text-label-sm text-on-surface-variant">Pay in cash when your order arrives.</p>
                </div>
              </div>
              {error && <p role="alert" className="text-error font-label-sm text-label-sm">{error}</p>}
              <Button
                variant="solid"
                type="submit"
                disabled={items.length === 0 || isProcessing}
                className="w-full py-4 flex items-center justify-center gap-3"
              >
                <span>{isProcessing ? 'Placing order...' : 'Place Order (Cash on Delivery)'}</span>
              </Button>
            </form>
          </div>
        </aside>

      </div>
    </main>
  );
};
