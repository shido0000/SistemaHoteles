export type Lang = 'es' | 'en';

const DICT: Record<Lang, Record<string, string>> = {
  es: {
    login: 'Entrar',
    logout: 'Salir',
    email: 'Email',
    password: 'Contraseña',
    dashboard: 'Dashboard',
    ingresos: 'Ingresos',
    recepcion: 'Recepción',
    housekeeping: 'Housekeeping',
    finanzas: 'Finanzas',
    facturas: 'Facturas',
    cadena: 'Cadena',
    marketing: 'Marketing',
    onboarding: 'Alta de hotel',
    issueInvoice: 'Emitir factura',
    rectify: 'Rectificar',
    print: 'Imprimir / PDF',
    reservationCode: 'Código de reserva',
    issuerNif: 'NIF emisor',
    series: 'Serie',
    number: 'Número',
    issuedAt: 'Emisión',
    total: 'Total',
    status: 'Estado',
    kind: 'Tipo',
    actions: 'Acciones',
    step: 'Paso',
    next: 'Siguiente',
    back: 'Atrás',
    create: 'Crear',
    hotelName: 'Nombre del hotel',
    city: 'Ciudad',
    taxId: 'CIF/NIF',
    address: 'Dirección',
    contactEmail: 'Email de contacto',
    roomTypes: 'Tipos de habitación',
    code: 'Código',
    name: 'Nombre',
    maxOccupancy: 'Ocupación máx.',
    totalRooms: 'Habitaciones',
    basePrice: 'Precio base (€)',
    review: 'Revisar y crear',
    created: 'Hotel creado correctamente',
    occupancy: 'Ocupación',
    adr: 'ADR',
    revpar: 'RevPAR',
    revenue: 'Ingresos',
    hotel: 'Hotel',
    nps: 'NPS',
    segments: 'Segmentos',
    campaigns: 'Campañas',
    send: 'Enviar',
    recipients: 'destinatarios',
    loading: 'Cargando…',
    save: 'Guardar',
    usuarios: 'Usuarios',
    role: 'Rol',
    active: 'Activo',
    activate: 'Activar',
    deactivate: 'Desactivar',
    createUser: 'Crear usuario',
    userCreated: 'Usuario creado correctamente',
    twoFactorCode: 'Código 2FA (app autenticadora)'
  },
  en: {
    login: 'Sign in',
    logout: 'Sign out',
    email: 'Email',
    password: 'Password',
    dashboard: 'Dashboard',
    ingresos: 'Revenue',
    recepcion: 'Front desk',
    housekeeping: 'Housekeeping',
    finanzas: 'Finance',
    facturas: 'Invoices',
    cadena: 'Chain',
    marketing: 'Marketing',
    onboarding: 'Hotel setup',
    issueInvoice: 'Issue invoice',
    rectify: 'Rectify',
    print: 'Print / PDF',
    reservationCode: 'Reservation code',
    issuerNif: 'Issuer VAT number',
    series: 'Series',
    number: 'Number',
    issuedAt: 'Issued',
    total: 'Total',
    status: 'Status',
    kind: 'Type',
    actions: 'Actions',
    step: 'Step',
    next: 'Next',
    back: 'Back',
    create: 'Create',
    hotelName: 'Hotel name',
    city: 'City',
    taxId: 'VAT number',
    address: 'Address',
    contactEmail: 'Contact email',
    roomTypes: 'Room types',
    code: 'Code',
    name: 'Name',
    maxOccupancy: 'Max occupancy',
    totalRooms: 'Rooms',
    basePrice: 'Base price (€)',
    review: 'Review and create',
    created: 'Hotel created successfully',
    occupancy: 'Occupancy',
    adr: 'ADR',
    revpar: 'RevPAR',
    revenue: 'Revenue',
    hotel: 'Hotel',
    nps: 'NPS',
    segments: 'Segments',
    campaigns: 'Campaigns',
    send: 'Send',
    recipients: 'recipients',
    loading: 'Loading…',
    save: 'Save',
    usuarios: 'Users',
    role: 'Role',
    active: 'Active',
    activate: 'Activate',
    deactivate: 'Deactivate',
    createUser: 'Create user',
    userCreated: 'User created successfully',
    twoFactorCode: '2FA code (authenticator app)'
  }
};

let current: Lang = (localStorage.getItem('sh_lang') as Lang) ?? 'es';
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  current = lang;
  localStorage.setItem('sh_lang', lang);
  listeners.forEach((fn) => fn());
}

export function subscribeLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function t(key: string): string {
  return DICT[current][key] ?? DICT.es[key] ?? key;
}
