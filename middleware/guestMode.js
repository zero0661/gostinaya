// Гостевой режим Гостиной: публичное чтение части комнат без входа (v2.0).
// Управление: GOSTINAYA_GUEST_MODE=on|off в .env (по умолчанию off —
// поведение полностью совпадает с прежним: всё закрыто до входа).
// Писать (темы, сообщения, жалобы) гости не могут ни при каком режиме:
// все изменяющие POST-маршруты по-прежнему требуют сессию участника.
import requireGuest from './requireGuest.js';

export const GUEST_READ_ENV = 'GOSTINAYA_GUEST_MODE';

// Комнаты, открытые гостям на чтение: обсуждение статей и новости проекта.
// Темы сообщества, участники, профиль и уведомления остаются за авторизацией.
export const PUBLIC_READ_ROOMS = ['articles', 'news'];

export function isGuestReadEnabled() {
    return process.env[GUEST_READ_ENV] === 'on';
}

export function isPublicRoom(room) {
    return PUBLIC_READ_ROOMS.includes(String(room || ''));
}

// Маршрут, доступный гостю без сессии, когда гостевой режим включён;
// при выключенном режиме поведение прежнее — redirect на вход.
export function requireGuestOrPublic(req, res, next) {
    if (isGuestReadEnabled()) {
        return next();
    }

    return requireGuest(req, res, next);
}

// SQL-фрагмент "AND t.room IN (...)" для ограничения выборки набором комнат.
// Ничего не добавляет, если rooms не задан (видно всё, как раньше).
export function buildRoomFilterClause(rooms, column = 't.room') {
    if (!Array.isArray(rooms) || rooms.length === 0) {
        return { clause: '', params: [] };
    }

    const placeholders = rooms.map(() => '?').join(', ');

    return { clause: ` AND ${column} IN (${placeholders})`, params: rooms.slice() };
}
