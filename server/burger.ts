// The English-speaking burger restaurant (second restaurant). Prices in EGP.
// DEMO VALUES — replace with the real restaurant's details.
import type { MenuItem } from './menu.js';

export const RESTAURANT_NAME = 'Smash Bros Burgers';

export const MENU: MenuItem[] = [
  { id: 'classic_smash', name: 'Classic Smash Burger', category: 'Burgers', sizes: { single: 150, double: 210 } },
  { id: 'cheese_smash', name: 'Cheese Smash Burger', category: 'Burgers', sizes: { single: 165, double: 230 } },
  { id: 'bbq_bacon', name: 'BBQ Beef Bacon Burger', category: 'Burgers', sizes: { single: 185, double: 250 } },
  { id: 'crispy_chicken', name: 'Crispy Chicken Burger', category: 'Burgers', price: 160 },
  { id: 'veggie', name: 'Veggie Burger', category: 'Burgers', price: 140 },
  { id: 'fries', name: 'Fries', category: 'Sides', sizes: { regular: 45, large: 65 } },
  { id: 'cheese_fries', name: 'Cheese Fries', category: 'Sides', price: 75 },
  { id: 'onion_rings', name: 'Onion Rings', category: 'Sides', price: 60 },
  { id: 'nuggets', name: 'Chicken Nuggets', category: 'Sides', sizes: { '6 pieces': 80, '9 pieces': 110 } },
  { id: 'milkshake', name: 'Milkshake (vanilla, chocolate or strawberry)', category: 'Drinks', price: 90 },
  { id: 'soft_drink', name: 'Soft Drink', category: 'Drinks', price: 25 },
  { id: 'water', name: 'Water', category: 'Drinks', price: 15 },
  { id: 'brownie', name: 'Chocolate Brownie', category: 'Desserts', price: 70 },
];

export const DELIVERY_FEE = 25;
export const OPENING_HOURS = 'from 1 PM to 2 AM, every day';
export const DELIVERY_AREAS = ['Nasr City', 'Heliopolis', 'Maadi', 'Dokki', 'Mohandessin', 'Zamalek', 'Downtown', 'New Cairo'];
export const MIN_ORDER = 100; // EGP, before delivery fee
export const ETA_MINUTES = { delivery: 40, pickup: 15 };
export const PAYMENT_METHODS = { cash: 'cash on delivery', card_on_delivery: 'card on delivery' } as const;
