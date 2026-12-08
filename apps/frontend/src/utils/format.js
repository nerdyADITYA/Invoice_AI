// Aditya: Indian rupee formatting (lakh/crore grouping) shared by the invoice list and detail pages.
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const formatInr = (n) => inr.format(n);
