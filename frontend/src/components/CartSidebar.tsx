import React from 'react';
import { AlertCircle, Clock3, Minus, Plus, ShoppingBasket, Trash2 } from 'lucide-react';
import { CartState } from '../types';

interface Props {
  cart: CartState;
  error?: string | null;
  onUpdateQty: (itemId: string, quantity: number) => void;
  onClearCart: () => void;
  onPromptCheckout: () => void;
}

export const CartSidebar: React.FC<Props> = ({
  cart,
  error,
  onUpdateQty,
  onClearCart,
  onPromptCheckout,
}) => {
  return (
    <aside className="flex h-[38vh] min-h-64 w-full shrink-0 flex-col border-t border-[#eae9e5] bg-white lg:h-auto lg:w-[22rem] lg:border-l lg:border-t-0">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-extrabold tracking-tight text-slate-900">Your basket</h2>
            {cart.items.length > 0 && (
              <span className="rounded-full bg-[#f1edfa] px-2 py-0.5 text-[10px] font-bold text-[#6845c7]">
                {cart.items.reduce((total, item) => total + item.quantity, 0)} items
              </span>
            )}
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
            {cart.restaurant?.name || "No restaurant selected"}
            {cart.estimated_eta_minutes ? (
              <span className="inline-flex items-center gap-1">
                <span aria-hidden="true">·</span><Clock3 size={12} aria-hidden="true" /> ~{cart.estimated_eta_minutes} min
              </span>
            ) : ""}
          </p>
        </div>
        {cart.items.length > 0 && (
          <button
            onClick={onClearCart}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-50"
          >
            <Trash2 size={13} aria-hidden="true" /> Clear
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="mx-4 mt-4 flex items-start gap-2 rounded-xl border border-rose-100 bg-rose-50 px-3 py-2.5 text-xs leading-5 text-rose-700">
          <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
        {cart.items.length === 0 ? (
          <div className="flex h-full min-h-40 flex-col items-center justify-center px-4 text-center">
            <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#f5f2fb] text-[#7552d5]">
              <ShoppingBasket size={26} strokeWidth={1.7} aria-hidden="true" />
            </span>
            <h3 className="text-sm font-bold text-slate-800">A good meal starts here</h3>
            <p className="mt-1.5 max-w-56 text-xs leading-5 text-slate-500">
              Tell Genie what you’re craving and your basket will take shape.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {cart.items.map((item) => (
              <li
                key={item.dish_id}
                className="flex items-start justify-between gap-3 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm shadow-slate-100"
              >
                <div className="min-w-0 flex-1 pr-1">
                  <div className="text-sm font-bold leading-5 text-slate-800">{item.name}</div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {item.veg_type && (
                      <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                        {item.veg_type}
                      </span>
                    )}
                    {item.allergens?.map((a) => (
                      <span
                        key={a}
                        className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
                      >
                        {a}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 text-xs font-semibold text-slate-600">
                    ₹{item.unit_price} <span className="font-normal text-slate-400">each</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
                  <button
                    type="button"
                    aria-label={`Remove one ${item.name}`}
                    onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:text-orange-600"
                  >
                    <Minus size={13} aria-hidden="true" />
                  </button>
                  <span className="min-w-6 text-center text-xs font-bold text-slate-700">
                    {item.quantity}
                  </span>
                  <button
                    type="button"
                    aria-label={`Add one ${item.name}`}
                    disabled={item.quantity >= 50}
                    onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-white hover:text-orange-600 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                </div>
                <span className="sr-only">Line total ₹{item.line_total}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {cart.items.length > 0 && (
        <div className="border-t border-slate-100 bg-gradient-to-b from-white to-[#faf9fc] p-5">
          <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
            <span>Subtotal</span>
            <span>₹{cart.subtotal}</span>
          </div>
          {cart.delivery_fee > 0 && (
            <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
              <span>Delivery</span><span>₹{cart.delivery_fee}</span>
            </div>
          )}
          {cart.taxes > 0 && (
            <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
              <span>Taxes</span><span>₹{cart.taxes}</span>
            </div>
          )}
          <div className="mb-4 flex items-center justify-between border-t border-dashed border-[#dcd5ec] pt-3 text-sm font-extrabold text-slate-900">
            <span>Estimated total</span><span>₹{cart.total}</span>
          </div>
          <button
            onClick={onPromptCheckout}
            className="w-full rounded-xl bg-[#7552d5] py-3 text-sm font-bold text-white shadow-md shadow-violet-200 transition hover:bg-[#6541c5]"
          >
            Preview your order
          </button>
          <p className="mt-2 text-center text-[10px] text-slate-400">You’ll review everything before placing it.</p>
        </div>
      )}
    </aside>
  );
};
