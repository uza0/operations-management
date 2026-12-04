/**
 * Operations Management — database schema
 * ---------------------------------------------------------------------------
 * Data model rule (spec §45): identity, person, event participation and
 * operational assignment are four separate tables and must never be merged.
 *
 *   users          -> authentication + permissions
 *   team_members   -> a person who works events (reusable across events)
 *   event_members  -> that person participating in ONE event (+ secure token)
 *   assignments    -> that participation's location + task + time
 *
 * Portability: only `sqliteTable`, `text`, `integer` and `real` are used, all
 * of which have direct PostgreSQL equivalents. Times are stored as "HH:mm"
 * strings and calendar days as "YYYY-MM-DD" so no timezone conversion can ever
 * corrupt an arrival time. See docs/POSTGRES_MIGRATION.md.
 */
import { sql, relations } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  real,
  blob,
  index,
  uniqueIndex,
  primaryKey,
} from 'drizzle-orm/sqlite-core';

const now = sql`(unixepoch() * 1000)`;

const timestamps = {
  createdAt: integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(now),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(now),
};

/* -------------------------------------------------------------------------- */
/* Identity & access                                                          */
/* -------------------------------------------------------------------------- */

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    email: text('email'),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    /** ADMIN | TEAM_LEADER | GATE_LEADER */
    role: text('role').notNull(),
    /** Grants access to system-wide account and role administration. */
    systemDeveloper: integer('system_developer', { mode: 'boolean' }).notNull().default(false),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    /** A Gate Leader account is backed by a real field person. */
    teamMemberId: text('team_member_id').references(() => teamMembers.id, {
      onDelete: 'set null',
    }),
    /** Two-step sign-in: the authenticator secret, encrypted; set while setting up too. */
    totpSecret: text('totp_secret'),
    /** Null until the first code is confirmed: only then does sign-in ask for one. */
    totpEnabledAt: integer('totp_enabled_at', { mode: 'timestamp' }),
    /** JSON list of SHA-256 hashes of the unused recovery codes. */
    totpRecovery: text('totp_recovery'),
    /** The last 30-second step accepted, so one code cannot be used twice. */
    totpLastStep: integer('totp_last_step'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('users_username_unique').on(t.username),
    index('users_role_idx').on(t.role),
  ],
);

/**
 * Explicit grant of one event to one non-admin user. Without a row here a Team
 * Leader cannot reach the event at all (spec §3.2). `gateId` narrows a Gate
 * Leader to a single gate (spec §3.3).
 */
export const eventAccess = sqliteTable(
  'event_access',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** TEAM_LEADER | TEAM_LEADER_ASSISTANT | GATE_LEADER */
    role: text('role').notNull(),
    gateId: text('gate_id'),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    index('event_access_user_idx').on(t.userId),
    index('event_access_event_idx').on(t.eventId),
  ],
);

/* -------------------------------------------------------------------------- */
/* People & places (reusable across events)                                   */
/* -------------------------------------------------------------------------- */

export const teamMembers = sqliteTable(
  'team_members',
  {
    id: text('id').primaryKey(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    employeeCode: text('employee_code').notNull(),
    /**
     * The Super Key card they carry.
     *
     * It belongs to the ticketing system, not to this one: a supervisor at a
     * gate reads it off the card in someone's hand to tie the person in front
     * of him to the account scanning tickets. Optional, because not everyone
     * has been issued one and a missing card is no reason to be unable to add
     * a man to tomorrow's event.
     */
    cardNumber: text('card_number'),
    /** Small approved profile image shown in promoter pages and the team roster. */
    photoUrl: text('photo_url'),
    /** Member-submitted image waiting for a supervisor to approve it. */
    pendingPhotoUrl: text('pending_photo_url'),
    /**
     * He asked to be left out of the group story cards (the night's team, his
     * gate's team). His own cards are unaffected; it only keeps his face off
     * pictures other people post.
     */
    hideFromGroupCards: integer('hide_from_group_cards', { mode: 'boolean' }).notNull().default(false),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    /**
     * On the company's payroll, not on this one.
     *
     * A few people work the events on a monthly contract: they are on the
     * team, they stand at a gate, they are counted in the staffing and they
     * answer the questionnaire — but what they are owed is settled elsewhere
     * and has nothing to do with this system. The distinction matters because
     * the alternative is a zero next to their name, and a zero reads as an
     * unpaid debt rather than as "not our column".
     */
    salaried: integer('salaried', { mode: 'boolean' }).notNull().default(false),
    /**
     * What this person is paid for one event, in dinars.
     *
     * Set once on the person rather than argued about per event: most of the
     * team are on the standard rate, a few are on a higher one by agreement,
     * and the supervisor's answer to "how much does he get" should be in one
     * place and change in one place. Null means "whatever this event pays",
     * which is the right answer for somebody new until a rate is agreed.
     *
     * It is copied onto each event membership when they are invited, so the
     * figure a closed event was settled at stays what it was settled at.
     */
    defaultPay: real('default_pay'),
    /**
     * The supervisor's own shortlist: the people he wants beside the new
     * faces when a big night needs more hands than usual.
     *
     * A label and nothing more. It changes no pay, no access and no order on
     * any page a promoter or a team leader sees; only the admin's roster and
     * the admin's "add to event" picker ever read it.
     */
    favorite: integer('favorite', { mode: 'boolean' }).notNull().default(false),
    /*
     * Taken off the roster by the admin. Somebody who has worked an event
     * cannot be erased without erasing that event's attendance and pay, so he
     * is set aside instead: inactive, gone from the roster and every picker,
     * and still named on the history he is part of. Null for everyone else.
     */
    removedAt: integer('removed_at', { mode: 'timestamp_ms' }),
    notes: text('notes'),
    /*
     * How this person signs in: their phone number and a four-digit code,
     * typed once and then remembered by the session below.
     *
     * Hashed, never stored as it was issued. Four digits do not survive an
     * attacker holding the table either way — what actually protects it is
     * that the code is useless without the phone number it belongs to, and
     * that guessing is rate-limited. The hash is here so that nobody reading
     * the database over somebody's shoulder, or a backup of it, walks away
     * with a working code.
     */
    accessCodeHash: text('access_code_hash'),
    accessCodeSetAt: integer('access_code_set_at', { mode: 'timestamp_ms' }),
    /** Set to lock the person out without touching anything else of theirs. */
    accessCodeRevokedAt: integer('access_code_revoked_at', {
      mode: 'timestamp_ms',
    }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('team_members_code_unique').on(t.employeeCode),
    index('team_members_active_idx').on(t.active),
  ],
);

export const venues = sqliteTable('venues', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  address: text('address'),
  description: text('description'),
  mapImageUrl: text('map_image_url'),
  /**
   * Where the place actually is, for the briefing a member receives on their
   * phone. Either a link someone pasted (Google Maps, and anything else that
   * opens in a maps app) or coordinates captured from a device standing there —
   * the second is what a venue with no address on any map needs.
   */
  locationUrl: text('location_url'),
  latitude: real('latitude'),
  longitude: real('longitude'),
  ...timestamps,
});

/* -------------------------------------------------------------------------- */
/* Events                                                                      */
/* -------------------------------------------------------------------------- */

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** FOOTBALL_MATCH | CONCERT | THEATER | COMEDY | FESTIVAL | EXHIBITION | CONFERENCE | PROMOTIONAL | OTHER */
    type: text('type').notNull(),
    venueId: text('venue_id')
      .notNull()
      .references(() => venues.id, { onDelete: 'restrict' }),
    /** "YYYY-MM-DD" — a calendar day, deliberately timezone-free. */
    date: text('date').notNull(),
    /** "HH:mm" */
    startTime: text('start_time').notNull(),
    /** "HH:mm" — when the field team must be on site. */
    teamArrivalTime: text('team_arrival_time').notNull(),
    /**
     * When the team stands down, as "HH:mm".
     *
     * Together with the arrival time this is the shift the whole team works,
     * set once when the event is created. Every assignment starts from these
     * two, so adding the forty-eighth person asks nothing about hours; only
     * somebody whose hours genuinely differ carries their own.
     *
     * Null on events created before this existed — those keep whatever their
     * assignments already say.
     */
    teamDepartureTime: text('team_departure_time'),
    description: text('description'),
    /**
     * The event's poster, as an /uploads/ path. Shrunk to a 640px WebP when it
     * is uploaded, and served with a year-long immutable cache, so the CDN
     * answers every view after the first. Null means the plain card.
     */
    posterUrl: text('poster_url'),
    /**
     * The company's own number for this event.
     *
     * It comes from the ticketing side, and it arrives whenever it arrives:
     * sometimes with the booking, sometimes a week after the night is over
     * and somebody is reconciling. So it is nullable, it is editable at any
     * point in an event's life including after it is archived, and nothing
     * depends on it — it exists so that a figure in this system and a figure
     * in theirs can be put beside each other.
     */
    externalId: text('external_id'),
    /**
     * When somebody changed this night's attendance after its money had gone
     * out, if anybody did.
     *
     * Attendance is what decided the money, so a change after the handover
     * leaves the record and the transfer disagreeing. The change is allowed —
     * a supervisor sometimes has to correct a real mistake — but it is never
     * silent: the evening carries this from then on.
     */
    editedAfterPayoutAt: integer('edited_after_payout_at', { mode: 'timestamp_ms' }),
    /**
     * When a supervisor took this event back a stage by hand, and so took it
     * off the clock.
     *
     * The stages move themselves now: an event whose crew is due becomes
     * live, one whose attendance is finished closes, one that is paid is
     * archived. That made moving one backwards pointless — the conditions
     * that carried it forward were still true, so the next sweep carried it
     * forward again within minutes, and a supervisor reopening a night to
     * correct it watched it shut in his face. While this is set the sweep
     * leaves the event alone; moving it forward by hand clears it.
     */
    heldAt: integer('held_at', { mode: 'timestamp_ms' }),
    /** One-off approval to settle chair setup before its event is closed. */
    seatPayDetachedAt: integer('seat_pay_detached_at', { mode: 'timestamp_ms' }),
    seatPayDetachedBy: text('seat_pay_detached_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    seatPayDetachedReason: text('seat_pay_detached_reason'),
    /*
     * The companies putting the night on with us — a sponsor, an organiser,
     * sometimes two or three of them.
     *
     * Free text on purpose: it is a name the company writes on its own forms,
     * not something this system has opinions about, and it is read back into
     * the payment file beside every chair shift. A list the office would have
     * to maintain would be one more thing to maintain, and the names change
     * with every booking.
     */
    partners: text('partners'),
    /**
     * CASUAL | TZ_SHIRT | FORMAL — what the team wears. Empty on events made
     * before the choice existed; those fall back to the rule by event type.
     */
    dressCode: text('dress_code'),
    /** The event's chat rooms are open only when this is on; chosen per event. */
    chatEnabled: integer('chat_enabled', { mode: 'boolean' }).notNull().default(false),
    /** DRAFT | PLANNING | READY | LIVE | COMPLETED | ARCHIVED */
    status: text('status').notNull().default('DRAFT'),
    /** Per-event map override; falls back to the venue map. */
    mapImageUrl: text('map_image_url'),
    /** A PDF floor plan is an event-specific map source. */
    mapDocumentUrl: text('map_document_url'),
    /** HTTPS link to an interactive third-party plan such as Seats.io. */
    mapLinkUrl: text('map_link_url'),
    reportNotes: text('report_notes'),
    /**
     * Work days this event is worth to someone who worked it — the baseline
     * every member starts from, which an individual can be moved off. One day
     * is the ordinary case; an event whose team sets up the hall the day
     * before is worth two to the people who did that, and they carry the
     * difference on their own row, not here.
     */
    creditDaysDefault: real('credit_days_default').notNull().default(1),
    /**
     * What this event pays one promoter, in Iraqi dinars — the baseline every
     * member starts from, which an individual can be moved off.
     *
     * This replaces `credit_days_default` above: the company pays per event,
     * not per day, so the figure that matters at the end of a month is a sum
     * of money rather than a count of days. The old column is left in place
     * because migrations here only ever add, never drop, and because the day
     * figures already recorded against past events are the only record of
     * what those events were reckoned at; nothing reads it any more.
     */
    payDefault: real('pay_default').notNull().default(35000),
    /**
     * How long someone has to answer an invitation to THIS event, in hours.
     *
     * Per event because the answer depends on the event: a fortnight's notice
     * for a league match, four hours for a concert that was moved. Null
     * follows the house default.
     */
    responseWindowHours: integer('response_window_hours'),
    /**
     * When the board stopped being a draft.
     *
     * A supervisor builds a distribution over days: he drags a man onto a
     * gate, moves him off at midnight, swaps two sections in the morning. If
     * every drag reached the promoters' phones, each of them would be told
     * three times where to stand and twice that it changed — and the one who
     * acted on the first message is at the wrong gate. So the board is a
     * draft until somebody says it is ready, and only then does a promoter
     * see his place.
     *
     * Null means draft, which is also what every event created before this
     * column existed reads as — the safe side: nothing is published by
     * accident, and the supervisor publishes it himself.
     */
    boardPublishedAt: integer('board_published_at', { mode: 'timestamp_ms' }),
    boardPublishedById: text('board_published_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /**
     * Opens the read-only distribution sheet to anyone holding the link.
     *
     * The sheet is the printed gate roster in web form: names, gates and
     * tasks — the same thing that gets taped to the wall at the venue. It
     * carries no phone numbers and no personal member links, and the token
     * can be rotated at any time, which revokes every copy of the old link.
     */
    boardToken: text('board_token'),
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [index('events_status_idx').on(t.status), index('events_date_idx').on(t.date)],
);

/**
 * Participation of a team member in one event, carrying the secure personal
 * token used by the passwordless member portal (spec §3.4 / §12).
 */
export const eventMembers = sqliteTable(
  'event_members',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'restrict' }),
    /** INVITED | CONFIRMED | ACTIVE | CANCELLED */
    status: text('status').notNull().default('INVITED'),
    /** Membership exists only to give someone a private chair-setup invitation. */
    chairSetupOnly: integer('chair_setup_only', { mode: 'boolean' }).notNull().default(false),
    /** 32 random hex chars from crypto.randomBytes — never derived from an id. */
    token: text('token').notNull(),
    tokenExpiresAt: integer('token_expires_at', { mode: 'timestamp_ms' }),
    /** Reserve members are on the team but excluded from gate staffing counts. */
    isReserve: integer('is_reserve', { mode: 'boolean' }).notNull().default(false),
    /**
     * What this event is worth to THIS person, when it is not the event's
     * default: two days for someone who came the day before to lay out the
     * seating, half a day for someone who covered part of a shift. Null means
     * "the ordinary case" and follows the event — so raising an event's
     * default later still moves everyone who was never singled out.
     *
     * Absence is handled by the rule, not by this column: see
     * src/server/services/credit.ts.
     */
    creditDays: real('credit_days'),
    /**
     * What this event pays THIS person, when it is not the event's default.
     * Null — the ordinary case — follows the event, so raising an event's
     * figure later still moves everyone who was never singled out, and the
     * handful of people on their own rate keep it.
     *
     * Absence is handled by the rule, not by this column: see
     * src/server/services/credit.ts.
     */
    payAmount: real('pay_amount'),
    /** Why this person is off the default — it appears in the payroll report. */
    creditNote: text('credit_note'),
    /**
     * TEAM_LEADER | ASSISTANT_TEAM_LEADER | GATE_LEADER | SECTION_SUPERVISOR.
     *
     * Null — the ordinary case — is an ordinary member, so nothing has to be
     * filled in for the great majority of a roster. It lives here rather than
     * on the assignment because it describes the person's standing in this
     * event, which survives being moved from one gate to another; a gate
     * leader's gate is simply wherever their assignment puts them.
     *
     * assignments.isGateLeader and gates.gateLeaderId stay in step with the
     * GATE_LEADER value (src/server/actions/board.ts), so every screen that
     * already knew about gate leaders keeps working unchanged.
     */
    eventRole: text('event_role'),
    /** Event-specific football sales assignment. Kept separate from eventRole so
     * sales payroll never changes the person's promoter role at concerts. */
    salesRole: text('sales_role'),
    /**
     * When this person was last sent their briefing, and by whom. Compared
     * against the assignment's own updatedAt so a member who was moved after
     * being told can be flagged — telling someone the wrong gate is worse than
     * telling them nothing.
     */
    /*
     * That this person has answered the questionnaire — never what they
     * answered. The answers live in `feedback_responses`, which carries no
     * member id, so this column is what makes chasing the rest possible
     * without making anyone's answers findable.
     */
    /*
     * How this person is paid for THIS event, stamped when they are added
     * from their standing contract. Kept per event rather than read live off
     * the person, so that someone coming off a monthly contract in March does
     * not make January's closed events suddenly owe him money.
     */
    payMode: text('pay_mode').notNull().default('EVENT'),
    /**
     * The handing-over this person's pay for this event went out in.
     *
     * Null means still owed. It is what makes a balance mean "not yet paid"
     * rather than "ever earned", and it is what stops a rate correction from
     * repricing money that has already left the building.
     */
    payoutId: text('payout_id').references(() => payouts.id, { onDelete: 'set null' }),
    feedbackAt: integer('feedback_at', { mode: 'timestamp_ms' }),
    /* ---- the invitation, and the answer to it ------------------------- */

    /**
     * When an answer stops being useful.
     *
     * Computed once, when the link is sent, and stored — never recomputed on
     * the way in. A deadline that moves every time the page is opened is not
     * a deadline, it is a sliding promise, and the man refreshing at midnight
     * would see eighteen hours left for ever.
     */
    respondBy: integer('respond_by', { mode: 'timestamp_ms' }),
    /** When they said yes. */
    confirmedAt: integer('confirmed_at', { mode: 'timestamp_ms' }),
    /** When they said no, and which of the short reasons they picked. */
    declinedAt: integer('declined_at', { mode: 'timestamp_ms' }),
    declineReason: text('decline_reason'),
    notifiedAt: integer('notified_at', { mode: 'timestamp_ms' }),
    notifiedById: text('notified_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Set when a supervisor silences him in the event's chat; he can still read. */
    chatMutedAt: integer('chat_muted_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('event_members_token_unique').on(t.token),
    uniqueIndex('event_members_event_person_unique')
      .on(t.eventId, t.teamMemberId)
      .where(sql`${t.chairSetupOnly} = 0`),
    index('event_members_event_idx').on(t.eventId),
  ],
);

/* -------------------------------------------------------------------------- */
/* Operational locations                                                       */
/* -------------------------------------------------------------------------- */

export const gates = sqliteTable(
  'gates',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** GENERAL | VIP | STAFF | PLAYERS | MEDIA | OTHER */
    type: text('type').notNull().default('GENERAL'),
    description: text('description'),
    capacity: integer('capacity'),
    requiredStaff: integer('required_staff').notNull().default(1),
    /** INACTIVE | READY | ACTIVE | CLOSED */
    status: text('status').notNull().default('INACTIVE'),
    gateLeaderId: text('gate_leader_id'),
    sortOrder: integer('sort_order').notNull().default(0),
    /**
     * The columns this location is divided into on the distribution board —
     * a JSON array of task codes, e.g. ["ELECTRONIC_SCANNING","INFORMATION"].
     *
     * A gate is not one undifferentiated group of people: it is a scanning
     * line and an information desk, and the supervisor thinks in those
     * columns when handing out names. Null means the location has not been
     * divided yet and falls back to a sensible default for its kind.
     */
    lanes: text('lanes'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('gates_event_name_unique').on(t.eventId, t.name),
    index('gates_event_idx').on(t.eventId),
  ],
);

export const workingPoints = sqliteTable(
  'working_points',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** SCANNER_AREA | WRISTBAND_AREA | VIP_AREA | INFORMATION | CROWD_GUIDANCE | STAFF_ENTRANCE | PLAYER_ENTRANCE | EMERGENCY | TECHNICAL | OTHER */
    type: text('type').notNull().default('OTHER'),
    description: text('description'),
    requiredStaff: integer('required_staff').notNull().default(1),
    /** INACTIVE | READY | ACTIVE | CLOSED */
    status: text('status').notNull().default('INACTIVE'),
    sortOrder: integer('sort_order').notNull().default(0),
    /**
     * The columns this location is divided into on the distribution board —
     * a JSON array of task codes, e.g. ["ELECTRONIC_SCANNING","INFORMATION"].
     *
     * A gate is not one undifferentiated group of people: it is a scanning
     * line and an information desk, and the supervisor thinks in those
     * columns when handing out names. Null means the location has not been
     * divided yet and falls back to a sensible default for its kind.
     */
    lanes: text('lanes'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('working_points_event_name_unique').on(t.eventId, t.name),
    index('working_points_event_idx').on(t.eventId),
  ],
);

/* -------------------------------------------------------------------------- */
/* Assignments — the core operational object                                   */
/* -------------------------------------------------------------------------- */

export const assignments = sqliteTable(
  'assignments',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    eventMemberId: text('event_member_id')
      .notNull()
      .references(() => eventMembers.id, { onDelete: 'cascade' }),
    /**
     * Exactly one of gateId / workingPointId is set. Enforced in
     * src/server/services/assignments.ts and, on PostgreSQL, by a CHECK
     * constraint (see docs/POSTGRES_MIGRATION.md).
     */
    gateId: text('gate_id').references(() => gates.id, { onDelete: 'restrict' }),
    workingPointId: text('working_point_id').references(() => workingPoints.id, {
      onDelete: 'restrict',
    }),
    /** ELECTRONIC_SCANNING | PAPER_TICKETS | CROWD_GUIDANCE | ... */
    task: text('task').notNull(),
    /** "HH:mm" */
    arrivalTime: text('arrival_time').notNull(),
    shiftStart: text('shift_start').notNull(),
    shiftEnd: text('shift_end').notNull(),
    isGateLeader: integer('is_gate_leader', { mode: 'boolean' })
      .notNull()
      .default(false),
    notes: text('notes'),
    /** ASSIGNED | CONFIRMED | CHANGED | CANCELLED */
    status: text('status').notNull().default('ASSIGNED'),
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    updatedById: text('updated_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps,
  },
  (t) => [
    index('assignments_event_idx').on(t.eventId),
    index('assignments_member_idx').on(t.eventMemberId),
    index('assignments_gate_idx').on(t.gateId),
    index('assignments_wp_idx').on(t.workingPointId),
    index('assignments_status_idx').on(t.status),
  ],
);

/** Immutable move history: "Amir moved from Gate 4 to Gate 6" (spec §15). */
export const assignmentChanges = sqliteTable(
  'assignment_changes',
  {
    id: text('id').primaryKey(),
    assignmentId: text('assignment_id')
      .notNull()
      .references(() => assignments.id, { onDelete: 'cascade' }),
    fromLocation: text('from_location'),
    toLocation: text('to_location'),
    fromTask: text('from_task'),
    toTask: text('to_task'),
    fromArrival: text('from_arrival'),
    toArrival: text('to_arrival'),
    reason: text('reason'),
    changedById: text('changed_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    changedByName: text('changed_by_name').notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [index('assignment_changes_assignment_idx').on(t.assignmentId)],
);

/* -------------------------------------------------------------------------- */
/* Attendance                                                                  */
/* -------------------------------------------------------------------------- */

export const attendance = sqliteTable(
  'attendance',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    eventMemberId: text('event_member_id')
      .notNull()
      .references(() => eventMembers.id, { onDelete: 'cascade' }),
    /** PENDING | PRESENT | LATE | ABSENT | EXCUSED */
    status: text('status').notNull().default('PENDING'),
    /**
     * When the person actually arrived and left, as "HH:mm" — the same shape
     * as every other clock value in this schema, and for the same reason: a
     * timestamp is read back through whatever timezone the server happens to
     * run in, so an arrival recorded at 17:05 in Baghdad displayed as 14:05
     * once the app moved to a host running on UTC. A clock string reads back
     * as the clock it was written from.
     *
     * Both are optional and stay editable: the supervisor is often writing
     * down what happened an hour ago, not clocking someone in live.
     */
    checkInTime: text('check_in_time'),
    checkOutTime: text('check_out_time'),
    /**
     * The timestamp columns these replaced. Nothing reads or writes them any
     * more; they stay so that upgrading an existing database is a pure
     * addition — no dropped column, no rewritten table, nothing to lose if an
     * upgrade is interrupted. Drop them in a later release, once no deployment
     * still holds times only in this form.
     */
    legacyCheckInAt: integer('check_in_at', { mode: 'timestamp_ms' }),
    legacyCheckOutAt: integer('check_out_at', { mode: 'timestamp_ms' }),
    /**
     * The moment the person said they had arrived, from their own phone.
     *
     * Kept apart from the supervisor's approval on purpose. One is when he
     * got there; the other is when somebody with a radio got round to looking
     * at his name. Treating the second as the first is how a man who stood at
     * the gate from five o'clock is recorded as arriving at six.
     */
    reportedArrivalAt: integer('reported_arrival_at', { mode: 'timestamp_ms' }),
    /** When a supervisor confirmed it, and who. */
    approvedAt: integer('approved_at', { mode: 'timestamp_ms' }),
    approvedById: text('approved_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** The moment they said they were leaving, same distinction. */
    reportedDepartureAt: integer('reported_departure_at', { mode: 'timestamp_ms' }),
    recordedById: text('recorded_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('attendance_member_unique').on(t.eventMemberId),
    index('attendance_event_idx').on(t.eventId),
    index('attendance_status_idx').on(t.status),
  ],
);

/* -------------------------------------------------------------------------- */
/* Communication                                                               */
/* -------------------------------------------------------------------------- */

export const announcements = sqliteTable(
  'announcements',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    message: text('message').notNull(),
    /** NORMAL | IMPORTANT | URGENT */
    priority: text('priority').notNull().default('NORMAL'),
    /** EVENT | GATE | WORKING_POINT | MEMBER */
    audience: text('audience').notNull().default('EVENT'),
    gateId: text('gate_id').references(() => gates.id, { onDelete: 'cascade' }),
    workingPointId: text('working_point_id').references(() => workingPoints.id, {
      onDelete: 'cascade',
    }),
    eventMemberId: text('event_member_id').references(() => eventMembers.id, {
      onDelete: 'cascade',
    }),
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** An optional picture under the text, served from /uploads. */
    imageUrl: text('image_url'),
    /**
     * When the picture is cleared to free the space, if the person posting
     * chose a lifetime for it. The announcement itself stays; only the
     * picture goes. Null keeps it.
     */
    imageExpiresAt: integer('image_expires_at', { mode: 'timestamp_ms' }),
    createdByName: text('created_by_name').notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    index('announcements_event_idx').on(t.eventId),
    index('announcements_priority_idx').on(t.priority),
  ],
);

export const issues = sqliteTable(
  'issues',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** SCANNER | CROWD_CONGESTION | MISSING_STAFF | TICKET | WRISTBAND | SECURITY | TECHNICAL | OTHER */
    type: text('type').notNull(),
    description: text('description').notNull(),
    /** LOW | MEDIUM | HIGH | CRITICAL */
    priority: text('priority').notNull().default('MEDIUM'),
    /** OPEN | ACKNOWLEDGED | IN_PROGRESS | RESOLVED | CLOSED */
    status: text('status').notNull().default('OPEN'),
    gateId: text('gate_id').references(() => gates.id, { onDelete: 'set null' }),
    workingPointId: text('working_point_id').references(() => workingPoints.id, {
      onDelete: 'set null',
    }),
    reportedByMemberId: text('reported_by_member_id').references(
      () => eventMembers.id,
      { onDelete: 'set null' },
    ),
    reportedByUserId: text('reported_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reporterName: text('reporter_name').notNull(),
    acknowledgedAt: integer('acknowledged_at', { mode: 'timestamp_ms' }),
    resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
    resolvedById: text('resolved_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    resolutionNote: text('resolution_note'),

    /**
     * The id the reporting device gave this report before it ever reached a
     * server.
     *
     * A promoter inside a full stadium has no signal, so a report is written
     * to their own phone first and sent when the network comes back — which
     * means the same report can be sent twice: once by the retry, once by the
     * tap they made again because nothing seemed to happen. The device's id is
     * what lets the server recognise the second one as the first, so it is
     * unique and it is the only thing standing between an operations board and
     * a wall of duplicates.
     */
    clientId: text('client_id'),

    /**
     * Who owns this report RIGHT NOW — not who eventually closed it.
     *
     * The gate's own leader gets it on arrival: they are standing nearest to
     * it and can act without asking anyone. `resolvedById` below records who
     * finished it, which is a different question and often a different person.
     */
    assigneeUserId: text('assignee_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    assignedAt: integer('assigned_at', { mode: 'timestamp_ms' }),

    /**
     * When this report becomes late.
     *
     * Set once, at creation, from the priority — a medical call is two
     * minutes and a shortage of wristbands is half an hour, and treating them
     * alike is how a board full of red stops meaning anything. Nothing runs in
     * the background to check it: "late" is computed when somebody looks, which
     * is the only honest thing a server with no scheduler can claim.
     */
    dueAt: integer('due_at', { mode: 'timestamp_ms' }),

    /** When it passed its target unanswered and reached the team leader. */
    escalatedAt: integer('escalated_at', { mode: 'timestamp_ms' }),

    /**
     * The reporter said it is still happening after someone marked it resolved.
     *
     * This is the half of the loop that decides whether anyone reports anything
     * a second time: a promoter who watches a real problem get closed from a
     * desk, and has no way to say so, stops using the system that evening.
     */
    reopenedAt: integer('reopened_at', { mode: 'timestamp_ms' }),
    reopenCount: integer('reopen_count').notNull().default(0),

    ...timestamps,
  },
  (t) => [
    index('issues_event_idx').on(t.eventId),
    index('issues_status_idx').on(t.status),
    index('issues_assignee_idx').on(t.assigneeUserId),
    uniqueIndex('issues_client_id_unique').on(t.clientId),
  ],
);

/* -------------------------------------------------------------------------- */
/* The main-gate detail                                                        */
/* -------------------------------------------------------------------------- */

/**
 * A posting at the venue's own front gate for the hours before the doors of
 * the hall itself open.
 *
 * At a mall venue the audience starts arriving four or five hours early, long
 * before the hall gates are staffed, and they come through the complex's main
 * entrance rather than through any of the event's gates. So a handful of
 * people are pulled forward to stand there — some scanning tickets, some
 * fitting wristbands — and two hours before the show they go back to the posts
 * they are actually assigned to.
 *
 * It is modelled separately from `assignments` for exactly that reason: these
 * people have NOT been moved. Their gate assignment is still theirs, is still
 * what the staffing arithmetic counts and what the printed sheet shows them
 * against; this is an earlier shift on top of it. Writing it as an assignment
 * would make every one of them look like a reassignment and leave their real
 * gate one short.
 *
 * Optional by design: most venues never need one, so an event has no detail
 * until somebody creates it.
 */
export const mainGateDetails = sqliteTable(
  'main_gate_details',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** What the place is called — "البوابة الرئيسية للمجمع" and the like. */
    name: text('name').notNull(),
    /** "HH:mm", like every other clock value here — never a timestamp. */
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    notes: text('notes'),
    ...timestamps,
  },
  (t) => [uniqueIndex('main_gate_details_event_unique').on(t.eventId)],
);

export const mainGateMembers = sqliteTable(
  'main_gate_members',
  {
    id: text('id').primaryKey(),
    detailId: text('detail_id')
      .notNull()
      .references(() => mainGateDetails.id, { onDelete: 'cascade' }),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    eventMemberId: text('event_member_id')
      .notNull()
      .references(() => eventMembers.id, { onDelete: 'cascade' }),
    /** Usually ELECTRONIC_SCANNING or WRISTBAND_FITTING — the pair at a gate. */
    task: text('task').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('main_gate_members_unique').on(t.detailId, t.eventMemberId),
    index('main_gate_members_event_idx').on(t.eventId),
  ],
);

/**
 * The crew that sets out the chairs the day before.
 *
 * Most events at a hall are built before they happen: somebody spends the
 * afternoon before putting out rows of seats so that the evening itself can
 * start on time. It is a different day, a different job and a different rate
 * from the event, and until now the system had no idea it existed — the
 * people who did it either went unpaid or were paid on a piece of paper.
 *
 * It is optional: one row per event, and only for the events that need it.
 *
 * The rate is flat and lives here rather than on each person. Everyone on
 * this shift is paid the same for it whatever they earn on the night —
 * including whoever leads them — and keeping one number on the shift is what
 * makes that true by construction instead of by remembering.
 */
export const seatSetupDetails = sqliteTable(
  'seat_setup_details',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** "YYYY-MM-DD" — its own day, usually the one before the event. */
    date: text('date').notNull(),
    /** "HH:mm", like every other clock value here — never a timestamp. */
    startTime: text('start_time').notNull(),
    /**
     * When they expect to finish, which on this shift is a guess: the chairs
     * are done when they are done. Arrival and departure are recorded per
     * person, and neither is held to this.
     */
    endTime: text('end_time'),
    notes: text('notes'),
    /** PLANNING | READY | IN_PROGRESS | COMPLETED | ARCHIVED. READY notifies the assigned crew. */
    status: text('status').notNull().default('PLANNING'),
    /** Lets a later return to READY produce a fresh notification. */
    readyVersion: integer('ready_version').notNull().default(0),
    /** Flat, for everyone on the shift. 30,000 IQD unless changed. */
    payAmount: real('pay_amount').notNull().default(30000),
    ...timestamps,
  },
  /*
   * Several shifts per event, not one. A hall of six thousand seats is not
   * laid out in an afternoon: the big events are built over two or three
   * days, each of them a day's work and a day's pay for whoever turns up.
   */
  (t) => [index('seat_setup_details_event_idx').on(t.eventId, t.date)],
);

export const seatSetupMembers = sqliteTable(
  'seat_setup_members',
  {
    id: text('id').primaryKey(),
    detailId: text('detail_id')
      .notNull()
      .references(() => seatSetupDetails.id, { onDelete: 'cascade' }),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    eventMemberId: text('event_member_id')
      .notNull()
      .references(() => eventMembers.id, { onDelete: 'cascade' }),
    /** The handover that paid this chair day, independently from event pay. */
    payoutId: text('payout_id').references(() => payouts.id, { onDelete: 'set null' }),
    /*
     * "HH:mm" and both nullable. This shift does not keep to a timetable:
     * people arrive as they can and leave when the room is ready, and a
     * required time would only be a number somebody has to correct later.
     */
    checkInTime: text('check_in_time'),
    checkOutTime: text('check_out_time'),
    /** Whether the day is counted for them. Set when the supervisor says so. */
    attended: integer('attended', { mode: 'boolean' }).notNull().default(false),
    notes: text('notes'),
    sortOrder: integer('sort_order').notNull().default(0),

    /*
     * The chair day is invited in its own right.
     *
     * It is a different day's work for a different fee, and a man can be free
     * on the Thursday afternoon and busy on the Friday night, or the other way
     * round. So being picked for the crew asks him a question of its own, and
     * his answer to the event's invitation is not an answer to this one.
     */
    notifiedAt: integer('notified_at', { mode: 'timestamp_ms' }),
    respondBy: integer('respond_by', { mode: 'timestamp_ms' }),
    confirmedAt: integer('confirmed_at', { mode: 'timestamp_ms' }),
    declinedAt: integer('declined_at', { mode: 'timestamp_ms' }),
    declineReason: text('decline_reason'),

    /*
     * And it is attended in its own right, by the same two sentences as the
     * event itself: he says he is here, somebody who can see him says so too.
     * `attended` — the fact that decides the fee — is set by the approval and
     * by nothing he can press himself.
     */
    reportedArrivalAt: integer('reported_arrival_at', { mode: 'timestamp_ms' }),
    approvedAt: integer('approved_at', { mode: 'timestamp_ms' }),
    approvedById: text('approved_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    reportedDepartureAt: integer('reported_departure_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('seat_setup_members_unique').on(t.detailId, t.eventMemberId),
    index('seat_setup_members_event_idx').on(t.eventId),
    index('seat_setup_members_payout_idx').on(t.payoutId),
  ],
);

/**
 * What an evening cost, beside what it paid.
 *
 * Water for a gate in July, a taxi for somebody sent across town for
 * wristbands, a print run of the distribution sheet — small sums the team
 * leader puts out of his own pocket or the company's, and which until now
 * lived in a note on his phone and were argued about a week later.
 *
 * Deliberately NOT part of anybody's credit. A promoter's pay is a rate times
 * an attendance and nothing else; an expense is the event's cost, not a
 * person's earning, and merging the two would make "what do we owe the team"
 * a figure nobody could check. It is totalled per event and it stays there.
 */
export const eventExpenses = sqliteTable(
  'event_expenses',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** FOOD | TRANSPORT | SUPPLIES | PRINTING | EQUIPMENT | OTHER */
    category: text('category').notNull().default('OTHER'),
    description: text('description').notNull(),
    /** Dinars. */
    amount: real('amount').notNull(),
    /**
     * Who it was paid to, when it was paid to somebody.
     *
     * Most costs belong to the evening and to nobody in particular — water for
     * the crew, a roll of tape. Some are handed to a person: a taxi fare, a
     * phone top-up. The company's payment file draws that same line, and draws
     * it by bank account: a cost with a name on it goes out on the person's
     * own row, alongside their fee, and one without goes on the sheet of
     * running costs. Null is the ordinary case.
     */
    teamMemberId: text('team_member_id').references(() => teamMembers.id, {
      onDelete: 'set null',
    }),
    /**
     * The handover this cost went out in, if it has gone out.
     *
     * The same stamp the fees carry, and for the same reason: the file it
     * names is a transfer instruction, and anything unstamped is picked up by
     * the next one. Without it every export would carry the same costs again.
     */
    payoutId: text('payout_id').references(() => payouts.id, {
      onDelete: 'set null',
    }),
    /** Who entered it — a cost with no name on it is one nobody answers for. */
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    ...timestamps,
  },
  (t) => [
    index('event_expenses_event_idx').on(t.eventId),
    index('event_expenses_payout_idx').on(t.payoutId),
  ],
);

/**
 * What one person's rate has been, and from when.
 *
 * The rate on the person is what the next invitation copies. This is the
 * record of how it got there — and the thing that makes a correction
 * possible: "he has been on fifty since the twelfth" is a different statement
 * from "he is on fifty now", and only the first one can put right an event
 * that was already invited at the old figure.
 *
 * Append-only. A rate that turns out to be wrong is corrected by recording
 * the right one from the right date, never by editing the line that says what
 * everybody believed at the time.
 */
export const memberRates = sqliteTable(
  'member_rates',
  {
    id: text('id').primaryKey(),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    /** Dinars for one event. Zero is a real answer: see `salaried`. */
    amount: real('amount').notNull(),
    /** "YYYY-MM-DD" — events from this date on are worth this. */
    effectiveFrom: text('effective_from').notNull(),
    note: text('note'),
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    ...timestamps,
  },
  (t) => [index('member_rates_member_idx').on(t.teamMemberId, t.effectiveFrom)],
);

/**
 * One handing-over of wages, covering a span of dates.
 *
 * The company does not pay by the month or by the night: several events pile
 * up and are settled together. So "what is owed" is not a sum of everything
 * ever worked — it is the sum of what has not yet been handed over, and that
 * needs a record of each handing-over rather than a date somebody remembers.
 *
 * The span is by event date. An event outside it stays owed and joins the
 * next one by doing nothing at all, which is the behaviour that matters: a
 * man who worked the twentieth when the payout ran to the nineteenth keeps
 * his twentieth.
 */
export const payouts = sqliteTable(
  'payouts',
  {
    id: text('id').primaryKey(),
    /** "YYYY-MM-DD", inclusive at both ends. */
    fromDate: text('from_date').notNull(),
    toDate: text('to_date').notNull(),
    /** What it came to, kept as written so a later rate change cannot move it. */
    totalAmount: real('total_amount').notNull(),
    /** How many people it covered. */
    peopleCount: integer('people_count').notNull().default(0),
    note: text('note'),
    /** What the running costs in this handover came to, beside the fees. */
    expensesTotal: real('expenses_total').notNull().default(0),
    /** How many lines went out in it — fees and costs together. */
    rowCount: integer('row_count').notNull().default(0),
    /**
     * The workbook exactly as it left, so it can be downloaded again as it was
     * sent rather than regenerated. A handover is a document somebody acted
     * on; rebuilding it later from today's data would quietly answer a
     * different question.
     */
    fileName: text('file_name'),
    fileBytes: blob('file_bytes', { mode: 'buffer' }),
    createdById: text('created_by_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdByName: text('created_by_name').notNull(),
    ...timestamps,
  },
  (t) => [index('payouts_range_idx').on(t.fromDate, t.toDate)],
);

/**
 * The company's own payment workbook, kept as the template to fill.
 *
 * Their form is fixed and we do not reproduce it — we write three sheets of
 * data into their own file and leave the rest of it, formulas and all, exactly
 * as they built it. Their Checks sheet then audits our figures by their rules,
 * which is what makes the file trustworthy to them on the first try. When they
 * change the form, a new upload is the whole migration.
 *
 * Stored in the database rather than on disk because the host has no writable
 * filesystem.
 */
export const paymentTemplates = sqliteTable('payment_templates', {
  id: text('id').primaryKey(),
  fileName: text('file_name').notNull(),
  bytes: blob('bytes', { mode: 'buffer' }).notNull(),
  size: integer('size').notNull(),
  /** Only one is current; uploading a new one retires the last. */
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  uploadedById: text('uploaded_by_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  uploadedByName: text('uploaded_by_name').notNull(),
  ...timestamps,
});

/* -------------------------------------------------------------------------- */
/* Feedback                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * What the people who actually worked the event thought of it.
 *
 * The closing report says what happened; this says how it felt to be standing
 * at gate 6 while it happened, which is where the next event's fixes come
 * from. One entry per person per event, written through their own personal
 * link and editable by them until they stop caring — never by a supervisor,
 * because feedback somebody else can rewrite is not feedback.
 *
 * It opens when the event is marked finished: before that the evening is not
 * over and the answer would be a guess.
 */
export const eventFeedback = sqliteTable(
  'event_feedback',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    eventMemberId: text('event_member_id')
      .notNull()
      .references(() => eventMembers.id, { onDelete: 'cascade' }),
    /** 1–5. The one number that can be averaged across events. */
    rating: integer('rating').notNull(),
    /** What went well, what went wrong, and what to do differently. */
    wentWell: text('went_well'),
    problems: text('problems'),
    suggestions: text('suggestions'),
    submittedAt: integer('submitted_at', { mode: 'timestamp_ms' }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('event_feedback_member_unique').on(t.eventId, t.eventMemberId),
    index('event_feedback_event_idx').on(t.eventId),
  ],
);

/**
 * The end-of-event questionnaire, kept deliberately apart from the person.
 *
 * There is no member id on this table and there is no way to put one back:
 * the row knows which event it belongs to and nothing else about who wrote
 * it. That is the whole point. The form promises the answers are anonymous,
 * and a promise that holds only as long as nobody opens the database is not
 * one worth making — a supervisor reading "the briefing was useless" should
 * not be able to find out who typed it, and neither should anyone else.
 *
 * Who has answered is tracked on the member row instead (`feedbackAt`), so
 * the chasing-up still works: the list of who has not replied is knowable,
 * what each of them said is not.
 *
 * `role` is the job the writer was doing, and it is recorded ONLY when enough
 * people shared that job to hide in — otherwise "the only person on VIP" is a
 * name written in a different alphabet.
 */
export const feedbackResponses = sqliteTable(
  'feedback_responses',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** The writer's task, or null when too few shared it to be anonymous. */
    role: text('role'),

    /* Before the gates opened. */
    instructionsClear: integer('instructions_clear'),
    knewDuties: text('knew_duties'),
    briefingLength: text('briefing_length'),

    /* How the evening was organised. */
    organisation: integer('organisation'),
    staffing: text('staffing'),
    distributionGood: text('distribution_good'),
    unsureMoments: text('unsure_moments'),
    unsureWhy: text('unsure_why'),

    /* When something went wrong. */
    knewWhoToAsk: text('knew_who_to_ask'),
    supportSpeed: integer('support_speed'),
    problemKind: text('problem_kind'),
    problemPrevention: text('problem_prevention'),

    /* The people who came to the event. */
    guestsInformed: text('guests_informed'),
    guestCommonIssue: text('guest_common_issue'),
    guestImprovement: text('guest_improvement'),

    /* The evening as a whole. */
    overall: integer('overall'),
    keepDoing: text('keep_doing'),
    hardest: text('hardest'),

    /* Next time. */
    workAgain: text('work_again'),
    moreResponsibility: text('more_responsibility'),
    freeNote: text('free_note'),

    submittedAt: integer('submitted_at', { mode: 'timestamp_ms' }).notNull(),
    ...timestamps,
  },
  (t) => [index('feedback_responses_event_idx').on(t.eventId)],
);

export const timelineItems = sqliteTable(
  'timeline_items',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    /** "HH:mm" */
    scheduledTime: text('scheduled_time').notNull(),
    /** UPCOMING | ACTIVE | COMPLETED | CANCELLED */
    status: text('status').notNull().default('UPCOMING'),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('timeline_event_idx').on(t.eventId)],
);

/* -------------------------------------------------------------------------- */
/* Map                                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Marker positions are NORMALIZED to the map image: x and y are 0..1, so the
 * same coordinates render correctly on a 27" desktop and a 5" phone
 * (spec §7 / §11).
 */
export const mapMarkers = sqliteTable(
  'map_markers',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    /** GATE | WORKING_POINT | VIP_ENTRANCE | SCANNER | WRISTBAND | TEAM_LEADER | GATE_LEADER | TEAM_MEMBER | INFORMATION | EMERGENCY | STAFF_ENTRANCE | PLAYER_ENTRANCE | OTHER */
    type: text('type').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    x: real('x').notNull(),
    y: real('y').notNull(),
    gateId: text('gate_id').references(() => gates.id, { onDelete: 'cascade' }),
    workingPointId: text('working_point_id').references(() => workingPoints.id, {
      onDelete: 'cascade',
    }),
    eventMemberId: text('event_member_id').references(() => eventMembers.id, {
      onDelete: 'cascade',
    }),
    ...timestamps,
  },
  (t) => [index('map_markers_event_idx').on(t.eventId)],
);

/* -------------------------------------------------------------------------- */
/* Audit                                                                       */
/* -------------------------------------------------------------------------- */

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id').references(() => events.id, { onDelete: 'cascade' }),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull(),
    /** CREATE | UPDATE | DELETE | STATUS_CHANGE | ASSIGN | REASSIGN | ATTENDANCE | ANNOUNCE | ISSUE | TOKEN_ROTATE | LOGIN */
    action: text('action').notNull(),
    /** EVENT | VENUE | GATE | WORKING_POINT | TEAM_MEMBER | EVENT_MEMBER | ASSIGNMENT | ATTENDANCE | ANNOUNCEMENT | ISSUE | MAP_MARKER | TIMELINE | USER */
    entity: text('entity').notNull(),
    entityId: text('entity_id'),
    entityLabel: text('entity_label'),
    /** Small, human-readable JSON snapshots. */
    oldValues: text('old_values'),
    newValues: text('new_values'),
    reason: text('reason'),
    summary: text('summary').notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    index('audit_event_idx').on(t.eventId),
    index('audit_entity_idx').on(t.entity, t.entityId),
    index('audit_created_idx').on(t.createdAt),
  ],
);

/* -------------------------------------------------------------------------- */
/* 16. Uploaded files                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Map images live here rather than on disk.
 *
 * Two hosts taught this: Next.js indexes `public/` once at boot, so a file
 * written there at runtime 404s until a restart; and a serverless host has no
 * writable disk at all. Images are downscaled before they are stored, so a row
 * stays small and the map loads fast on a stadium connection.
 */
export const uploads = sqliteTable('uploads', {
  /** The file name in the URL: /uploads/<name>. */
  name: text('name').primaryKey(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  data: blob('data', { mode: 'buffer' }).notNull(),
  uploadedById: text('uploaded_by_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamps.createdAt,
});

/* -------------------------------------------------------------------------- */
/* Relations                                                                   */
/* -------------------------------------------------------------------------- */

export const usersRelations = relations(users, ({ one, many }) => ({
  teamMember: one(teamMembers, {
    fields: [users.teamMemberId],
    references: [teamMembers.id],
  }),
  access: many(eventAccess),
}));

export const teamMembersRelations = relations(teamMembers, ({ many }) => ({
  eventMembers: many(eventMembers),
}));

export const venuesRelations = relations(venues, ({ many }) => ({
  events: many(events),
}));

export const eventsRelations = relations(events, ({ one, many }) => ({
  venue: one(venues, { fields: [events.venueId], references: [venues.id] }),
  createdBy: one(users, { fields: [events.createdById], references: [users.id] }),
  members: many(eventMembers),
  gates: many(gates),
  workingPoints: many(workingPoints),
  assignments: many(assignments),
  attendance: many(attendance),
  announcements: many(announcements),
  issues: many(issues),
  timeline: many(timelineItems),
  markers: many(mapMarkers),
  access: many(eventAccess),
}));

export const eventAccessRelations = relations(eventAccess, ({ one }) => ({
  event: one(events, { fields: [eventAccess.eventId], references: [events.id] }),
  user: one(users, { fields: [eventAccess.userId], references: [users.id] }),
  gate: one(gates, { fields: [eventAccess.gateId], references: [gates.id] }),
}));

export const eventMembersRelations = relations(eventMembers, ({ one, many }) => ({
  event: one(events, { fields: [eventMembers.eventId], references: [events.id] }),
  teamMember: one(teamMembers, {
    fields: [eventMembers.teamMemberId],
    references: [teamMembers.id],
  }),
  assignments: many(assignments),
  attendance: one(attendance, {
    fields: [eventMembers.id],
    references: [attendance.eventMemberId],
  }),
}));

export const gatesRelations = relations(gates, ({ one, many }) => ({
  event: one(events, { fields: [gates.eventId], references: [events.id] }),
  gateLeader: one(eventMembers, {
    fields: [gates.gateLeaderId],
    references: [eventMembers.id],
  }),
  assignments: many(assignments),
  markers: many(mapMarkers),
}));

export const workingPointsRelations = relations(workingPoints, ({ one, many }) => ({
  event: one(events, { fields: [workingPoints.eventId], references: [events.id] }),
  assignments: many(assignments),
  markers: many(mapMarkers),
}));

export const assignmentsRelations = relations(assignments, ({ one, many }) => ({
  event: one(events, { fields: [assignments.eventId], references: [events.id] }),
  eventMember: one(eventMembers, {
    fields: [assignments.eventMemberId],
    references: [eventMembers.id],
  }),
  gate: one(gates, { fields: [assignments.gateId], references: [gates.id] }),
  workingPoint: one(workingPoints, {
    fields: [assignments.workingPointId],
    references: [workingPoints.id],
  }),
  changes: many(assignmentChanges),
}));

export const assignmentChangesRelations = relations(assignmentChanges, ({ one }) => ({
  assignment: one(assignments, {
    fields: [assignmentChanges.assignmentId],
    references: [assignments.id],
  }),
}));

export const attendanceRelations = relations(attendance, ({ one }) => ({
  event: one(events, { fields: [attendance.eventId], references: [events.id] }),
  eventMember: one(eventMembers, {
    fields: [attendance.eventMemberId],
    references: [eventMembers.id],
  }),
  recordedBy: one(users, {
    fields: [attendance.recordedById],
    references: [users.id],
  }),
}));

/**
 * Announcements for everybody, not tied to one evening: they sit on the
 * home page of every promoter they are addressed to, pinned ones first,
 * until they expire.
 */
/**
 * The event's chat: one table for every room. `room` is CHANNEL (supervisors
 * post, everyone reads), EVENT (everyone), GATE:<id> / WP:<id> (one post's
 * team), or DM:<eventMemberId> (one member with whoever supervises him).
 * Archived to Telegram a week after the event and then deleted.
 */
export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    room: text('room').notNull(),
    senderEventMemberId: text('sender_event_member_id').references(() => eventMembers.id, { onDelete: 'set null' }),
    senderUserId: text('sender_user_id').references(() => users.id, { onDelete: 'set null' }),
    senderName: text('sender_name').notNull(),
    /** MEMBER | LEADER | STAFF */
    senderRole: text('sender_role').notNull(),
    body: text('body').notNull(),
    /** /uploads/chat-….webp when the message carries a picture; the file goes with the chat. */
    imageUrl: text('image_url'),
    deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index('chat_messages_room_idx').on(t.eventId, t.room, t.createdAt)],
);

export const generalAnnouncements = sqliteTable(
  'general_announcements',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    /** NORMAL | IMPORTANT | URGENT */
    priority: text('priority').notNull().default('NORMAL'),
    /** ALL (every active member) | ACTIVE (worked in the last 60 days) */
    audience: text('audience').notNull().default('ALL'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    imageUrl: text('image_url'),
    imageExpiresAt: integer('image_expires_at', { mode: 'timestamp_ms' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    /** How many people it was meant for when it went out, for «seen X of Y». */
    audienceSize: integer('audience_size').notNull().default(0),
    createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdByName: text('created_by_name').notNull(),
    createdAt: timestamps.createdAt,
  },
  (t) => [index('general_announcements_created_idx').on(t.createdAt)],
);

/**
 * Who has seen which announcement — event or general — first time only.
 * Written when the page that shows it is opened, so «seen» means it was on
 * his screen, not that a notification reached his phone.
 */
export const announcementReads = sqliteTable(
  'announcement_reads',
  {
    announcementId: text('announcement_id').notNull(),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    seenAt: integer('seen_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [uniqueIndex('announcement_reads_unique').on(t.announcementId, t.teamMemberId)],
);

export const announcementsRelations = relations(announcements, ({ one }) => ({
  event: one(events, { fields: [announcements.eventId], references: [events.id] }),
  gate: one(gates, { fields: [announcements.gateId], references: [gates.id] }),
  workingPoint: one(workingPoints, {
    fields: [announcements.workingPointId],
    references: [workingPoints.id],
  }),
  eventMember: one(eventMembers, {
    fields: [announcements.eventMemberId],
    references: [eventMembers.id],
  }),
}));

export const issuesRelations = relations(issues, ({ one }) => ({
  event: one(events, { fields: [issues.eventId], references: [events.id] }),
  gate: one(gates, { fields: [issues.gateId], references: [gates.id] }),
  workingPoint: one(workingPoints, {
    fields: [issues.workingPointId],
    references: [workingPoints.id],
  }),
  reportedByMember: one(eventMembers, {
    fields: [issues.reportedByMemberId],
    references: [eventMembers.id],
  }),
  resolvedBy: one(users, { fields: [issues.resolvedById], references: [users.id] }),
}));

export const timelineItemsRelations = relations(timelineItems, ({ one }) => ({
  event: one(events, { fields: [timelineItems.eventId], references: [events.id] }),
}));

export const mapMarkersRelations = relations(mapMarkers, ({ one }) => ({
  event: one(events, { fields: [mapMarkers.eventId], references: [events.id] }),
  gate: one(gates, { fields: [mapMarkers.gateId], references: [gates.id] }),
  workingPoint: one(workingPoints, {
    fields: [mapMarkers.workingPointId],
    references: [workingPoints.id],
  }),
  eventMember: one(eventMembers, {
    fields: [mapMarkers.eventMemberId],
    references: [eventMembers.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  event: one(events, { fields: [auditLogs.eventId], references: [events.id] }),
  actor: one(users, { fields: [auditLogs.actorId], references: [users.id] }),
}));

/* -------------------------------------------------------------------------- */
/* Inferred types                                                              */
/* -------------------------------------------------------------------------- */

/**
 * A promoter signed in on one device.
 *
 * The session is what makes the code worth typing once: it lives a year and
 * renews itself, so a man who signed in before the season opened is still
 * signed in at the end of it. It is also, free of charge, the device binding
 * that a link in a WhatsApp message could never have — a session belongs to
 * the browser it was created in and goes nowhere when the code is forwarded.
 *
 * Deliberately not the `users` session: a different cookie, a different
 * lookup, and no path between them. One mistake in shared middleware is all
 * it would take for a promoter to open a page of somebody else's.
 */
export const memberSessions = sqliteTable(
  'member_sessions',
  {
    id: text('id').primaryKey(),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    /** sha-256 of the cookie value. The value itself is never stored. */
    tokenHash: text('token_hash').notNull(),
    /** Something human to recognise in a list: "iPhone · Safari". */
    deviceLabel: text('device_label'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }).notNull(),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    uniqueIndex('member_sessions_token_unique').on(t.tokenHash),
    index('member_sessions_member_idx').on(t.teamMemberId),
  ],
);

/**
 * Sign-in attempts, so that guessing a four-digit code is not free.
 *
 * In a table rather than in memory because the site runs on serverless
 * functions: a counter held in a process is a counter that resets whenever
 * the platform feels like it, which is no counter at all.
 */
export const memberLoginAttempts = sqliteTable(
  'member_login_attempts',
  {
    id: text('id').primaryKey(),
    /** The normalised phone, so attempts follow the account, not the typing. */
    phoneKey: text('phone_key').notNull(),
    attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }).notNull(),
    succeeded: integer('succeeded', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('member_login_attempts_phone_idx').on(t.phoneKey, t.attemptedAt)],
);

/**
 * A one-time link that lets an office account choose a new password.
 *
 * Issued by the system's developer for a colleague who has forgotten theirs,
 * and sent to them by whatever means the two already trust — there is no
 * "forgot my password" button, because a button anybody can press for
 * anybody's username is a way to ask for somebody else's account.
 *
 * Only a hash of the link is kept. The row is a record that one was issued,
 * not a copy of it: somebody who could read this table should not thereby be
 * able to open the link.
 */
export const passwordResets = sqliteTable(
  'password_resets',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    issuedById: text('issued_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    /** Set when it is used, or when a newer link replaces it. */
    usedAt: integer('used_at', { mode: 'timestamp_ms' }),
  },
  (t) => [
    uniqueIndex('password_resets_token_unique').on(t.tokenHash),
    index('password_resets_user_idx').on(t.userId),
  ],
);

export type PaymentTemplate = typeof paymentTemplates.$inferSelect;
export type MemberSession = typeof memberSessions.$inferSelect;
export type MemberLoginAttempt = typeof memberLoginAttempts.$inferSelect;

export type User = typeof users.$inferSelect;
export type TeamMember = typeof teamMembers.$inferSelect;
export type Venue = typeof venues.$inferSelect;
export type Event = typeof events.$inferSelect;
export type EventMember = typeof eventMembers.$inferSelect;
export type Gate = typeof gates.$inferSelect;
export type WorkingPoint = typeof workingPoints.$inferSelect;
export type Assignment = typeof assignments.$inferSelect;
export type AssignmentChange = typeof assignmentChanges.$inferSelect;
export type AttendanceRecord = typeof attendance.$inferSelect;
export type Announcement = typeof announcements.$inferSelect;
export type Issue = typeof issues.$inferSelect;
export type TimelineItem = typeof timelineItems.$inferSelect;
export type MapMarker = typeof mapMarkers.$inferSelect;
export type MainGateDetail = typeof mainGateDetails.$inferSelect;
export type MainGateMember = typeof mainGateMembers.$inferSelect;
export type EventFeedback = typeof eventFeedback.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type Upload = typeof uploads.$inferSelect;

/**
 * A phone that has agreed to be told things.
 *
 * One row per browser, not per person: a promoter with a phone and a tablet
 * is two rows, and signing out of one leaves the other listening. The keys in
 * it are the browser's own — they encrypt the message so that the push
 * service carrying it cannot read it — and they are useless to anybody else,
 * which is why they live here rather than behind anything.
 *
 * Endpoints die quietly. A phone is wiped, an app is uninstalled, a browser
 * drops the subscription, and the push service answers 404 or 410 for ever
 * after. Those rows are deleted the moment that answer comes back, because a
 * dead endpoint that stays is a row that gets retried every event night until
 * somebody wonders why sending takes a minute.
 */
export const pushSubscriptions = sqliteTable(
  'push_subscriptions',
  {
    id: text('id').primaryKey(),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** What he would recognise it by, if he ever asks which phones are on. */
    deviceLabel: text('device_label'),
    lastSentAt: integer('last_sent_at', { mode: 'timestamp_ms' }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint').on(t.endpoint),
    index('push_subscriptions_member_idx').on(t.teamMemberId),
  ],
);

export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

/**
 * Reminders that have already gone out.
 *
 * The hour-before reminder is sent by whatever happens to run first — a cron,
 * or an ordinary page load on a busy evening — so the same reminder is offered
 * several times and must be sent once. A row here is the record that it was.
 */
export const pushSent = sqliteTable(
  'push_sent',
  {
    /** `${kind}:${subjectId}` — the thing itself, not an arbitrary id. */
    id: text('id').primaryKey(),
    sentAt: integer('sent_at', { mode: 'timestamp_ms' }).notNull(),
  },
);

/**
 * A handful of choices that belong to the company rather than to a row.
 *
 * Deliberately a key and a value and nothing else. There are two or three of
 * these in the whole system — which account the week's event costs are
 * reimbursed to, and whatever joins it — and a table per choice, or a column
 * bolted onto something unrelated, is how a settings screen becomes a
 * migration every time somebody asks a question.
 */
/**
 * An evening filed by the map editor: a name and a seats.io link, and if he
 * knows them a date and a venue. Not an event yet — an admin opens it, fills
 * in the rest and creates the event from it, which carries the link across.
 */
export const eventRequests = sqliteTable('event_requests', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  seatsUrl: text('seats_url').notNull(),
  date: text('date'),
  venueId: text('venue_id').references(() => venues.id, { onDelete: 'set null' }),
  /** PENDING until an admin creates the event from it, or sets it aside. */
  status: text('status').notNull().default('PENDING'),
  eventId: text('event_id').references(() => events.id, { onDelete: 'set null' }),
  createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  createdByName: text('created_by_name').notNull(),
  ...timestamps,
});

/**
 * A questionnaire link handed to the whole team — the company's own, or one
 * of ours. Posted by an admin or a team leader; every promoter with a sign-in
 * code is told, and sees it on his home screen until it expires.
 */
export const surveys = sqliteTable('surveys', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  url: text('url').notNull(),
  note: text('note'),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
  /** How many promoters were told when it went out. */
  sentTo: integer('sent_to').notNull().default(0),
  createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamps.createdAt,
});

/** Who opened which questionnaire from the app — one row per person. */
export const surveyOpens = sqliteTable(
  'survey_opens',
  {
    surveyId: text('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    teamMemberId: text('team_member_id')
      .notNull()
      .references(() => teamMembers.id, { onDelete: 'cascade' }),
    openedAt: integer('opened_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.surveyId, t.teamMemberId] })],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
  updatedById: text('updated_by_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  ...timestamps,
});

/**
 * Events that were deleted, kept whole so they can be put back.
 *
 * Deleting an event takes its team, gates, distribution, attendance and the
 * rest with it, and one wrong tap did exactly that to a real match. So before
 * the rows go, every one of them is written here as JSON — the event and
 * everything that hangs off it — and the system's developer can restore the
 * lot from the settings page. Nothing here is referenced by anything else:
 * the event it describes no longer exists.
 */
export const deletedEvents = sqliteTable('deleted_events', {
  id: text('id').primaryKey(),
  eventId: text('event_id').notNull(),
  name: text('name').notNull(),
  date: text('date'),
  deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }).notNull().default(now),
  deletedById: text('deleted_by_id').references(() => users.id, { onDelete: 'set null' }),
  deletedByName: text('deleted_by_name'),
  /** { tables: { [table]: rows[] } } — every row that the delete removed. */
  payload: text('payload').notNull(),
});
