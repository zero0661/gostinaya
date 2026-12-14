# Технический паспорт проекта «После логина» и Гостиной

**Назначение документа:** передача проекта разработчику или ИИ, развёртывание на новом сервере, восстановление после аварии и сопровождение без устных пояснений автора.

**Версия паспорта:** 2.0.1
**Дата фиксации:** 14 декабря 2026 года; после приёмки Сестры (98/100): задача «Гостиная v2.0 — гостевой режим» функционально завершена, паспорт принят как канонический документ; из техдолга выделены две приоритетные задачи (§8.2, §8.3 — после согласования Петра); добавлен контроль индексации (§7)
**Автор редакции:** Веста (по поручению Петра; пункт 1 и пункт 5 задания Сестры)
**Предыдущая редакция:** v1.9.5 от 09.10.2026 сохранена в `docs/archive/TECHNICAL-PASSPORT-v1.9.5-20261009-beget-era.md` (эра Beget, разделы 1–77). Не применять её адреса, SMTP, расписания и «действующее production» к текущему серверу — это история.

> Паспорт не содержит паролей, ключей, session secret и Ghost API secret. Они хранятся отдельно (`Ключи-и-доступы.md` в Обсидиане, SafeInCloud, `.env` на сервере).

## 1. Действующий production — 14 декабря 2026

| Объект | Состояние |
|---|---|
| Сервер | Alpine-01, Ubuntu, nginx 1.24.0, Docker; IP `188.137.153.152` |
| SSH | `root`, ключ `~/.ssh/afterlogin-admin` (Mac), host key закреплён 07.12.2026 (ED25519 `SHA256:n9BvdWod…`) |
| Домен | `milenin.pro` + www → 301; DNS в Cloudflare, **прокси выключен** (серое облако, ответы идут напрямую от nginx, заголовков `cf-*` нет) |
| TLS | Let's Encrypt, certbot, `fullchain.pem`/`privkey.pem` в `/etc/letsencrypt/live/milenin.pro/`; renew — таймер, dry-run успешен |
| Проект на сервере | `/srv/afterlogin-migration` (каталог 700, root) |
| Контейнеры (compose-проект `afterlogin_preview`, файл `/srv/afterlogin-migration/compose.json`) | `afterlogin_preview-ghost-1` (Ghost, `127.0.0.1:2368`), `afterlogin_preview-db-1` (MySQL для Ghost, internal), `afterlogin_preview-gostinaya-1` (node:22-bookworm, `127.0.0.1:3001`) |
| Код Гостиной | `/srv/afterlogin-migration/restore/gostinaya` → bind-mount `/app` в контейнер; запуск `node app.js`, NODE_ENV=production |
| БД Гостиной | SQLite `/srv/afterlogin-migration/restore/gostinaya/database/gostinaya.db`; сессии в файловом стор `database/sessions/` |
| Ghost контент | `/srv/afterlogin-migration/restore/ghost-content` → `/var/lib/ghost/content`; тема `afterlogin-seo-covers-20261206` |
| nginx конфиг | `/etc/nginx/sites-enabled/afterlogin-preview`; бэкапы `/root/nginx-backup-20261207/`, `/root/nginx-backup-20261214/` |
| Маршруты nginx | `= /robots.txt` → статика `/etc/nginx/static/robots.txt`; `= /health` → 3001 только с localhost; `/gostinaya` → 3001; остальное → 2368; acme-challenge на 80 |
| Сайт | https://milenin.pro — Ghost, двуязычный (RU основной + /en/), hreflang |
| Гостиная | https://milenin.pro/gostinaya/ — самописное Node/Express/EJS + SQLite, репозиторий `zero0661/gostinaya` |
| Статус | Оба приложения работают; гостевой режим 2.0 включён 14.12.2026 11:15 МСК по слову владельца |

## 2. Гостиная — гостевой режим 2.0

Управление: переменная `GOSTINAYA_GUEST_MODE=on|off` в `/srv/afterlogin-migration/restore/gostinaya/.env` (секция после строки 29). Смена флага: правка `.env` + `docker restart afterlogin_preview-gostinaya-1` — `dotenv.config()` в `app.js` перечитывает `.env` при старте процесса (env_file в compose.json действует только при создании контейнера). Откат: `off` + restart.

Матрица доступа (проверена 14.12.2026 локально на копии прод-базы и на проде):

| Маршрут | Гость | Участник | Модератор/Админ |
|---|---|---|---|
| `/gostinaya` (лендинг) | 200 | 302 → hall | |
| `/gostinaya/hall` | 200 + последние открытые обсуждения | 200 | |
| `/gostinaya/articles`, `/gostinaya/news` | 200 | 200 | |
| `/gostinaya/article/:ghostPostId` (редирект на тему) | работает | работает | |
| `/gostinaya/topic/:id` (room articles/news) | 200 | 200 | |
| `/gostinaya/topic/:id` (room discussions) | 302 → login?returnTo | 200 | |
| `/gostinaya/discussions`, `/members`, `/member/:id`, `/profile`, `/notifications`, `/welcome` | 302 → login?returnTo | 200 | |
| `/gostinaya/topic/:id/edit`, `/message/:id/edit`, `/:room/new` | 302 | 200/302 | |
| `/gostinaya/moderation` | 302 | 302 | 200 |
| POST topics/messages/reports/logout | 302 (не пишет) | работает | |
| `/gostinaya/api/session-status` | 200 `{authenticated:false}` | 200 `{authenticated:true,…}` | |
| `/gostinaya/api/translations/topic/:id` | 200 только для открытых комнат, 401 для закрытых | 200 | |

Публичные комнаты гостя: `articles`, `news` (`middleware/guestMode.js`, `PUBLIC_READ_ROOMS`). Конфиденциальность закрытых комнат защищена серверной проверкой комнаты темы (маршрут topic/:id смотрит `topic.room`). Писать гость не может ни при каком флаге.

Ключевые middleware: `requireGuestOrPublic`, `preventLoungePageCaching` (Cache-Control `private, no-store` на всех /gostinaya, кроме /public/), rate limits (`registrationRateLimit`, `loginIpRateLimit`, `loginCredentialRateLimit`, `verificationResendRateLimit`, `newsletterSignupRateLimit`, `passwordReset*`, `messagePublicationRateLimit` 30/10мин, `topicPublicationRateLimit` 5/час, `reportPublicationRateLimit` 10/час, `translationRateLimit` 30/10мин).

Индексация: публичные страницы гостевого чтения — `X-Robots-Tag: index, follow` + meta `index, follow`; приватные и страницы входа — `noindex, nofollow(, noarchive)` + `Disallow` в robots.txt. robots.txt отдаёт nginx из `/etc/nginx/static/robots.txt` (location `= /robots.txt`), содержит Ghost-правила + 18 правил исключения приватных путей Гостиной; Sitemap — Ghost (`/sitemap.xml`). Особенности учтены: Disallow не даёт «noindex» — он экономит краулинг; приватные страницы для бота отвечают 302 на noindex-login, поэтому контент не попадает в индекс; конфликтных директив между X-Robots-Tag и meta нет. Ghost sitemap не содержит страницы Гостиной (см. техдолг §8).

## 3. Роли и скрытие сообщений

Роли гостей: `guest` (участник), `author`, `moderator`, `admin` (`guests.role`). Модерация: `/gostinaya/moderation` — жалобы (reports), скрытие сообщений и тем (`discussion_messages.hidden_at`, `discussion_topics.hidden_at`), действия журналируются (`moderation_actions`).

**Процедура скрытия ранее опубликованного сообщения по просьбе автора** (введена вместе с гостевым режимом 2.0): автор пишет владельцу (Пётру) — Пётр передаёт модератору (себе как admin, Сестре или Весте) — сообщение скрывается штатным средством модерации (UI `/gostinaya/moderation` → скрыть сообщение). Скрытое сообщение остаётся видно автору и модераторам как «Сообщение скрыто модератором», тема и обсуждение не страдают. Самообслуживание (кнопка «скрыть моё сообщение» у автора) — кандидат в v2.1, см. техдолг §8. В публичных комнатах авторам сообщений по просьбе о скрытии вопросов не задаём.

## 4. Секреты и переменные окружения

Гостиная: `/srv/afterlogin-migration/restore/gostinaya/.env` (600, root) — `PORT`, `NODE_ENV`, `APP_URL`, `SESSION_SECRET`, `GHOST_ADMIN_API_URL`, `GHOST_ADMIN_API_KEY`, `GHOST_WEBHOOK_SECRET`, `OPENAI_API_KEY` (переводы обсуждений), `SMTP_*`, `MAIL_FROM`, `GOSTINAYA_BACKUP_DIR`, `GOSTINAYA_GUEST_MODE`. Значения не фиксируются в паспорте. Известный риск: SMTP-пароль Ghost (`mail__options__auth__pass`) остаётся в `compose.json` открытым текстом — техдолг §8, перенос в секрет-файл.

Ghost: `MYSQL_ROOT_PASSWORD` читается из контейнера `docker exec afterlogin_preview-db-1 printenv MYSQL_ROOT_PASSWORD`. Telegram-бот отчётов, Google/Яндекс ключи — см. `Ключи-и-доступы.md` (Обсидиан) и SafeInCloud.

## 5. Бэкапы и восстановление

- Ежедневный серверный бэкап: `/srv/afterlogin-backups/after-login-YYYYMMDDTHHMMSSZ/`, таймер `afterlogin-alpine-backup.timer` (03:0x UTC), 7 копий. Содержимое — базы и контент (восстановление проверено Сестрой 04.11, сценарий в её документе handoff).
- Штатный дамп SQLite Гостиной: `docker exec -w /app afterlogin_preview-gostinaya-1 npm run backup:create` → `database/backups/gostinaya-YYYYMMDDTHHMMSSZ-<hash>.db`, включает restore rehearsal. Делать перед каждым изменением кода/флага.
- Ручные бэкапы 14.12.2026: `/srv/afterlogin-guestmode-backup-20261214/` (ghost-db dump, nginx conf), `.env.bak-before-guestmode-20261214`, локальные копии на Mac в workspace `gostinaya-guest-mode/production-snapshot/`.
- nginx бэкапы: `/root/nginx-backup-20261207/`, `/root/nginx-backup-20261214/`.
- Восстановление Гостиной: положить дамп SQLite в `database/gostinaya.db` (при остановленном контейнере или через штатный restore-скрипт), при необходимости `npm ci`/`npm rebuild sqlite3`, `docker restart afterlogin_preview-gostinaya-1`, проверка `/health` и `/gostinaya`.
- Healthcheck: таймер `afterlogin-healthcheck.timer` каждые 5 минут. `/health` снаружи закрыт (403), работает только с localhost.
- Еженедельный отчёт: `afterlogin-weekly-report.timer` пн 04:00 UTC → Telegram `@petr_milen_ai_bot`.

## 6. Git и деплой

Локальный репозиторий на Mac (workspace AutoClaw): `gostinaya-guest-mode/app`. Ветки:
- `production-20261214` = `a4b0829` — снапшот серверного кода 14.12.2026 (включает осенние правки, отсутствовавшие в GitHub);
- `feature/guest-mode` = `fc2ff60` (cde6685 + f56444d + fc2ff60) — гостевой режим 2.0, деплоено на прод 14.12.

GitHub `zero0661/gostinaya` (публичный) — **синхронизирован 14.12.2026**: ветки `production-20261214` и `feature/guest-mode` опубликованы обычным push (force не применялся, существующие ветки и `main` не тронуты), merge выполнен merge-commit `--no-ff` локально (эквивалент PR: история трёх коммитов v2.0 сохранена; веб-PR недоступен под Contents-only токеном), тег `v2.0-guest-mode` запушен. Слияние в `main` и гармонизация `feature/article-subscriptions`/PR #34 — отдельное решение владельца и Сестры. Предпуш-проверка секретов (задача Сестры №1, 14.12): вся история просканирована на реальные значения (SMTP-пароль Ghost, SESSION_SECRET, GHOST_ADMIN_API_KEY) — ни один не встречается ни в одном коммите; `.env`/`*.db`/`sessions/` никогда не коммитились. Токен доступа — fine-grained PAT (Contents: RW, только репозиторий gostinaya) в связке ключей macOS; в репозитории и документации его нет. Детали — `docs/GIT-SYNC-PLAN-20261214.md`.

Деплой процесса (текущий, проверенный): свежий `npm run backup:create` → rsync изменённых файлов на сервер (список в отчёте Весты 14.12) → при необходимости правка `.env` → `docker restart afterlogin_preview-gostinaya-1` → `npm test` в контейнере (164/164 на 14.12) → проверки `/health`, матрица §2. Пакета `package.json` с локальными пометками npm не переносить.

## 7. Мониторинг и индексация

- Healthcheck 5 мин, weekly-report (GA4 + Метрика + GSC → Telegram) пн 04:00 UTC.
- IndexNow ключ в корне сайта (`/1c4f7adc8eca41cfda33baacc24d36c9.txt`), скрипты `audit/` в репо проекта.
- Search Console: sitemaps приняты; Яндекс.Вебмастер — счётчик 111852812.
- Cloudflare: DNS-провайдер, прокси выключен. При включении прокси: приватные страницы защищены `Cache-Control: private, no-store` (CF уважает и не кэширует HTML по умолчанию) — проверено отсутствие заголовков кэша на проде 14.12.
- **Контроль индексации Гостиной (замечание Сестры, приёмка 14.12):** `Disallow` не гарантирует отсутствия URL в выдаче. После начала индексации (первое появление гостевых страниц в GSC/Яндекс.Вебмастере или по `site:milenin.pro/gostinaya`) — проверить фактическое состояние: публичные статьи/новости присутствуют, приватные URL (members, discussions, profile, api, login) отсутствуют либо без контента; при обнаружении приватных URL с описанием — доложить владельцу и усилить (noindex не сработает без краула, рассмотреть авторизацию ботов или параметры GSC-удаления).

## 8. Технический долг (зафиксировано, не устранять в рамках задачи 2.0)

1. `database/db.js` — путь SQLite захардкожен; параметризовать `GOSTINAYA_DB_PATH` перед любой переезд-операцией.
2. SMTP-пароль Ghost в `compose.json` открытым текстом — перенести в env_file/секрет. **⬆ ВЫДЕЛЕНО в отдельную приоритетную задачу (приёмка Сестры 14.12): безопасное хранение + проверка возможного присутствия секрета в истории Git перед синком; выполнять только после согласования Петра.**
3. Расхождение production ↔ GitHub — **устранено 14.12.2026**: синхронизация выполнена по плану (ветки опубликованы, merge-commit, тег `v2.0-guest-mode`, история чиста от секретов). Остаток пункта: слияние в `main` и гармонизация `feature/article-subscriptions`/PR #34 — отдельное решение владельца и Сестры.
4. Тестовая тема «Проверка уведомлений — 2 октября» остаётся в БД (мусор, удалить по решению владельца).
5. Тест `news-preference-migration` падает на Node 24 (Mac); в контейнере Node 22 — проходит. Портабельность тестов.
6. Нет sitemap для гостевых страниц Гостиной (Ghost sitemap её не знает); кандидат — генерируемый `sitemap-gostinaya.xml` + IndexNow.
7. Самообслуживание автора: кнопка «скрыть моё сообщение» у автора своего сообщения (сейчас — только через владельца/модератора, §3); сохранение черновика ответа при переходе гостя на вход.
8. Сессии в файловом стор `database/sessions/` — периодическая чистка просроченных не настроена.
9. `app.js.before-webhook-json-limit-20261127` и прочие ad-hoc файлы в корне проекта на сервере — навести порядок при следующем регламентном обслуживании.
10. `docs/GHOST-*` и Beget-сценарии в docs — пометить историческими (актуальный деплой описан в §6).

## 9. История эр

1. Fornex VPS — закрыта (архивы удалены по поручению владельца; база/серверные копии сохранены).
2. Beget (155.212.138.23) — октябрь 2026, паспорт v1.9.5 (архив в `docs/archive/`), восстановление из архивов проверено Сестрой.
3. Alpine-01 (188.137.153.152) — с 04.11.2026: docker compose cutover, Ghost 6.69+ MySQL, тема SEO-covers (06.12), SEO-аудит и мониторинг (07.12), гостевой режим 2.0 (14.12.2026).
4. Правило сопровождения: изменения production — только с разрешения владельца; коммиты — по его утверждению; Золотой стандарт v1.2 обязателен; после каждого значимого шага — актуализировать этот паспорт.

*Веста, главный редактор и инженер проекта. Проверка всех утверждений этой редакции — матрица §2, тесты §6 и проверки 14.12.2026 в отчёте Весты.*
