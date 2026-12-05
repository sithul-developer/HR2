/**
 * Config.gs  -  Shared configuration: sheet names, column headers, roles,
 * employment/recruitment enums, evaluation defaults and Drive upload limits.
 */

const SHEETS = Object.freeze({
  STAFF:      'Staff Master Profile',
  STAFF_INDEX:'Staff Directory Index',
  EDUCATION:  'Education & Qualifications',
  CAREER:     'Service & Career History',
  PERF:       'Performance Evaluation',
  KPI_TEMPLATES: 'KPI Templates',
  TRAINING:   'Training & Development',
  VACANCIES:  'Vacancies & Recruitment',
  APPLICANTS: 'Applicants',
  REMARKS:    'Report Remarks',
  DASHBOARD:  'HR Dashboard',
  CONFIG:     'Config',
  AUDIT:      'AuditLog',
  USERS:      'UserRoles'
});

const HEADERS = Object.freeze({
  [SHEETS.STAFF]: [
    'Staff ID','Employee Code','Profile Photo URL','Full Name','Gender',
    'Date of Birth','Phone Number','Email Address','Residential Address',
    'Station Name','Position','Shift','Employment Type','Hire Date','Employment Status',
    'Supervisor','Work Location','Emergency Contact Name','Emergency Contact Phone',
    'Contract Start Date','Contract End Date','Probation End Date',
    'Resignation or Termination Date','Created At','Updated At','Active',
    'Department'
  ],
  /*
   * Materialised directory index (see StaffIndex.gs). One row per ACTIVE staff
   * record, kept sorted by full name so the browser can be served a single page
   * without reading the 29-column master sheet. `Packed` is a tab separated
   * string of the display fields; `Updated At` is diagnostic only.
   */
  [SHEETS.STAFF_INDEX]: [
    'Staff ID','Packed','Updated At'
  ],
  [SHEETS.EDUCATION]: [
    'Education Record ID','Staff ID','Education Level','Degree or Qualification',
    'Major or Field of Study','Institution Name','Country','Graduation Year',
    'Professional Certificate','Certification Expiry Date','Relevant Skills',
    'Remarks','Created At','Updated At'
  ],
  [SHEETS.CAREER]: [
    'Career Record ID','Staff ID','Effective Date','Previous Station',
    'Previous Position','New Station','New Position','Change Type',
    'Promotion Date','Transfer Date','Training Completed','Career Goal',
    'Promotion Eligibility','Supervisor','Remarks','Created At','Updated At'
  ],
  [SHEETS.TRAINING]: [
    'Training Record ID','Staff ID','Training Course','Training Provider',
    'Training Type','Completion Date','Training Hours','Certification Name',
    'Certification Expiry','Skills Acquired','Cost','Remarks',
    'Created At','Updated At'
  ],
  [SHEETS.PERF]: [
    'Evaluation ID','Staff ID','Evaluation Period','Evaluation Type','Evaluation Date',
    'Work Quality Score','Productivity Score','Teamwork Score','Communication Score',
    'Attendance Score','Leadership Score','Total Score','Performance Grade',
    'Evaluator Name','Achievements','Strengths','Areas for Improvement',
    'Development Plan','Evaluation Status','Next Evaluation Date','Approval Date',
    'Remarks','Created At','Updated At',
    'Evaluation Location','Department','Reporting To','KPI Template ID',
    'KPI Target Points','KPI Earned Points','KPI Rating','KPI Detail',
    'Overall Comments','Acknowledged By'
  ],
  [SHEETS.KPI_TEMPLATES]: [
    'Template ID','Name','Name (Khmer)','Title','Title (Khmer)','Company',
    'Department','Position','Employment Type','Sections','Ratings',
    'Is Default','Active','Version','Metric Count','Target Points','Notes',
    'Created At','Created By','Updated At','Updated By'
  ],
  [SHEETS.VACANCIES]: [
    'Vacancy ID','Position Title','Station Name','Department','Headcount',
    'Employment Type','Shift','Open Date','Target Close Date','Priority',
    'Hiring Manager','Status','Remarks','Created At','Updated At','Active'
  ],
  [SHEETS.APPLICANTS]: [
    'Applicant ID','Vacancy ID','Full Name','Email','Phone',
    'Stage','Applied Date','Interview Date','Offer Date','Hire Date',
    'CV URL','CV File Name','Notes','Created At','Updated At'
  ],
  [SHEETS.REMARKS]: [
    'Remark ID','Report Type','Scope Key','Remark','Created At','Created By','Updated At'
  ],
  [SHEETS.CONFIG]:   ['Key','Value','Updated At','Updated By'],
  [SHEETS.AUDIT]:    ['Log ID','Timestamp','User Email','Action','Entity','Entity ID','Summary'],
  [SHEETS.USERS]:    ['Email','Display Name','Role','Station Scope','Active',
                      'Password Hash','Password Salt','Password Updated At'],
  [SHEETS.DASHBOARD]:['Metric','Value','Note']
});

const ROLES = Object.freeze({
  SYS_ADMIN: 'SYSTEM_ADMIN',
  HR_ADMIN:  'HR_ADMIN',
  DEPT_MGR:  'DEPT_MANAGER',
  EVALUATOR: 'EVALUATOR',
  READ_ONLY: 'READ_ONLY'
});

/* ---------- password login ----------
 * Passwords are never stored: UserRoles keeps a random salt and
 * SHA-256(salt:password) stretched over PASSWORD_HASH_ROUNDS rounds.
 * A successful sign-in returns a random token whose record lives in the script
 * cache for SESSION_TTL_SECONDS (the CacheService maximum, 6 hours); every
 * browser call goes through `api()` in Api.gs, which resolves that token.
 */
const PASSWORD_MIN_LENGTH   = 8;
const PASSWORD_HASH_ROUNDS  = 220;
const SESSION_TTL_SECONDS   = 21600;      // 6 h - CacheService maximum
const SESSION_CACHE_PREFIX  = 'SESS:';
const LOGIN_FAIL_PREFIX     = 'LOGINFAIL:';
const LOGIN_MAX_ATTEMPTS    = 5;
const LOGIN_LOCK_SECONDS    = 900;        // 15 minutes

const VACANCY_STATUSES   = Object.freeze(['Open','On Hold','Closed','Filled','Cancelled']);
const VACANCY_PRIORITIES = Object.freeze(['Low','Medium','High','Urgent']);
const APPLICANT_STAGES   = Object.freeze(['Applied','Screening','Interview','Offer','Hired','Rejected','Withdrawn']);

const DEFAULT_WEIGHTS = Object.freeze({
  workQuality: 1, productivity: 1, teamwork: 1,
  communication: 1, attendance: 1, leadership: 1
});
const DEFAULT_THRESHOLDS = Object.freeze([
  { grade: 'A', min: 90, label: 'Excellent' },
  { grade: 'B', min: 80, label: 'Very Good' },
  { grade: 'C', min: 70, label: 'Good' },
  { grade: 'D', min: 60, label: 'Needs Improvement' },
  { grade: 'E', min: 0,  label: 'Unsatisfactory' }
]);
const DEFAULT_ALERT_DAYS = Object.freeze({ contract: 90, probation: 30, evaluation: 30, cert: 60 });

/* Org chart: Config key holding the manual "supervisor label -> staff id" map. */
const ORG_SUPERVISOR_MAP_KEY = 'ORG_SUPERVISOR_MAP';
/*
 * Org chart: head-office stations and positions that oversee every station.
 *
 *  - ORG_HQ_STATIONS lists the station / location names used by head office
 *    (QH, HQ, ...). Records there are matched for every station-scoped viewer
 *    and are added to the chart as managers when they manage someone on screen.
 *  - ORG_ALL_STATION_POSITIONS lists job titles that oversee all stations
 *    ("Retail Oil Business Operations Manager"). Such a value resolves against
 *    head-office holders before any station-local match.
 * Both are editable in System Settings -> Organizational Chart.
 */
const ORG_HQ_STATIONS_KEY = 'ORG_HQ_STATIONS';
const ORG_ALL_STATION_POSITIONS_KEY = 'ORG_ALL_STATION_POSITIONS';
const DEFAULT_HQ_STATIONS = Object.freeze(['QH', 'HQ', 'Head Office', 'Head Quarters']);
/* Shipped default: the retail-oil leadership role sits above every station. */
const DEFAULT_ALL_STATION_POSITIONS = Object.freeze(['Retail Oil Business Operations Manager']);

const PHOTO_FOLDER_NAME   = 'HR Staff Photos';
const PHOTO_MAX_BYTES     = 4 * 1024 * 1024;
const PHOTO_ALLOWED_MIME  = ['image/jpeg','image/png','image/webp'];

/*
 * Brand logo - the built-in BVM Petroleum mark can be replaced from
 * System Settings -> Company Logo (see Branding.gs). Uploads are raster only:
 * Google's HTML to PDF converter drops inline SVG, so an SVG letterhead would
 * come out empty.
 */
const BRAND_FOLDER_NAME       = 'HR Brand';
const BRAND_LOGO_CONFIG_KEY   = 'BRAND_LOGO';
const BRAND_LOGO_MAX_BYTES    = 2 * 1024 * 1024;
const BRAND_LOGO_ALLOWED_MIME = ['image/png','image/jpeg','image/webp'];
const BRAND_LOGO_PRINT_HEIGHT = 45;      // px, letterhead height on the PDFs
const BRAND_LOGO_PRINT_WIDTH  = 240;     // px, maximum letterhead width
// Documents print the logo uploaded in System Settings -> Company Logo, so the
// sidebar, tab icon, KPI banner and the exported Excel / PDF letterhead all show
// the same artwork. Set to false to print the built-in BVM Petroleum mark instead.
const BRAND_LOGO_DOCUMENTS_USE_UPLOAD = true;

/*
 * Favicon - the browser tab icon can be uploaded on its own from
 * System Settings -> Browser Tab Icon (see Favicon.gs), so HR does not have to
 * replace the company logo just to change the tab. Raster uploads are trimmed to
 * a 64 px square PNG by the browser; a Windows .ico or a vector .svg is stored
 * untouched. Both live in the same "HR Brand" Drive folder as the company logo.
 * The company logo is never used as the tab icon: an uploaded lockup is wide, so
 * at 16 px it turns into an unreadable smear.
 */
const FAVICON_CONFIG_KEY   = 'FAVICON';
const FAVICON_MAX_BYTES    = 256 * 1024;  // 256 KB - an icon never needs more
const FAVICON_RASTER_SIZE  = 64;          // px, square the browser paints
const FAVICON_ALLOWED_MIME = ['image/png','image/jpeg','image/webp','image/x-icon','image/svg+xml'];
/* Some browsers / operating systems label .ico files differently. */
const FAVICON_MIME_ALIASES = Object.freeze({
  'image/vnd.microsoft.icon': 'image/x-icon',
  'image/ico': 'image/x-icon',
  'image/icon': 'image/x-icon',
  'image/x-icon': 'image/x-icon'
});

const CV_FOLDER_NAME  = 'HR Staff CVs';
const CV_MAX_BYTES    = 5 * 1024 * 1024;
const CV_ALLOWED_MIME = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
];

const BRAND_COLOR = '#007B5F';

/**
 * Overall performance rating scale used by the KPI evaluation sheet.
 * `min` is inclusive and the list is evaluated from the highest threshold
 * downwards, so 110 scores "Best" and above 110 scores "Outstanding".
 */
const DEFAULT_KPI_RATINGS = Object.freeze([
  { label: 'Outstanding',          min: 110.01, note: 'Above 110 points',  labelKh: 'ល្អប្រសើរបំផុត' },
  { label: 'Best',                 min: 106,    note: '106 - 110 points',  labelKh: 'ល្អបំផុត' },
  { label: 'Good',                 min: 95,     note: '95 - 105 points',   labelKh: 'ល្អ' },
  { label: 'Improvement Required', min: 80,     note: '80 - 95 points',    labelKh: 'ត្រូវកែលម្អ' },
  { label: 'Below',                min: 0,      note: 'Below 80 points',   labelKh: 'ក្រោមការរំពឹងទុក' }
]);

/**
 * Default KPI template seeded into the `KPI Templates` sheet.
 *
 * Target points should add up to 100 so the sheet rating (Below / Improvement
 * Required / Good / Best / Outstanding) stays meaningful:
 *   Finance (33) + Process (50) + People (17) = 100
 *
 * From there every template is fully dynamic: sections and metrics are added,
 * removed or reordered in System Settings -> KPI Templates, and more templates
 * can be created and scoped to a department / position / employment type.
 * The template that ships here is the generic fallback for everyone.
 *
 * Metrics state how the Earning % is derived in `direction`:
 *   'points' - earning = result / targetPoint * 100, the formula every metric
 *              of the shipped template uses ("result 10 of 15 points" = 66.67 %)
 *   'higher' - earning = result / targetValue * 100 (needs `targetValue`)
 *   'lower'  - earning = targetValue / result * 100, 100 % at or below target
 *   'manual' - the evaluator types the percentage
 * All of them can still be overridden by typing into the Earning % box.
 */
const DEFAULT_KPI_TEMPLATE = Object.freeze({
  templateId: 'KPI-STD-2025',
  name: 'Station Operations (standard)',
  nameKh: 'ប្រតិបត្តិការស្ថានីយ៍ (ស្តង់ដារ)',
  title: 'Year End Performance Evaluation',
  titleKh: 'ការវាយតម្លៃលទ្ធផលការងារប្រចាំឆ្នាំ',
  company: 'Bright Victory Melong Petroleum Import Export Co., Ltd',
  department: '',
  position: '',
  employmentType: '',
  notes: 'Generic template used when no department / position template matches.',
  ratings: DEFAULT_KPI_RATINGS,
  sections: [
    {
      id: 'finance', name: 'Finance', nameKh: 'សហគ្រាស', metrics: [
        {
          id: 'fin_sales_volume', name: 'Sales Volume (L)', nameKh: 'បរិមាណលក់ (លីត្រ)',
          indicator: 'Actual sale of all retail products at the station',
          measurement: 'Retail Price Performance Report',
          target: 'Reach 55% of the 2025 plan (60% for 2026)',
          targetPoint: 13,
          direction: 'points',
        },
        {
          id: 'fin_opex', name: 'Optimization of the operating expenditure', nameKh: 'ការកាត់បន្ថយចំណាយប្រតិបត្តិការ',
          indicator: 'Total station expenses for the year against the approved budget',
          measurement: 'Station Profit and Loss Report',
          target: 'Minimise the station expenses',
          targetPoint: 5,
          direction: 'points',
        },
        {
          id: 'fin_receivable', name: 'Received sales amount from sale activity', nameKh: 'ប្រាក់ចំណូលពីសកម្មភាពលក់',
          indicator: 'Total revenue from selling collected on time',
          measurement: 'Deposits verified against the sales report',
          target: 'Cooperate and support the collection of outstanding debt',
          targetPoint: 5,
          direction: 'points',
        },
        {
          id: 'fin_non_tank', name: 'Non-Tank revenue', nameKh: 'ចំណូលក្រៅធុង',
          indicator: 'Oil market and lubricant products sold during the year',
          measurement: 'Retail Non-Tank Revenue Report',
          target: 'Monthly follow up and payment collection',
          targetPoint: 5,
          direction: 'points',
        },
        {
          id: 'fin_report_incident', name: 'Station report and incident management', nameKh: 'ការគ្រប់គ្រងរបាយការណ៍ និងហេតុការណ៍',
          indicator: 'Daily and monthly report of incidents, plus the daily report to the station manager',
          measurement: 'Actual daily and incident report from the station manager with the solution provided',
          target: 'Every report submitted in the correct format by 08:00 each day; any incident explained with a solution without delay',
          targetPoint: 5,
          direction: 'points',
        }
      ]
    },
    {
      id: 'process', name: 'Process', nameKh: 'ដំណើរការងារ', metrics: [
        {
          id: 'pro_customer_safety', name: 'Customer Service and Safety', nameKh: 'សេវាកម្មអតិថិជន និងសុវត្ថិភាព',
          indicator: 'Adherence to the 7 steps of the fuelling process, 5S and service quality: friendly, professional, fast, standard',
          measurement: 'Mystery shopping audit plus a walk-through review completed by the evaluator',
          target: 'Compliant for 6 consecutive months and at least 2 mystery shopper audits; zero complaints and no serious accident',
          targetPoint: 15,
          direction: 'points',
        },
        {
          id: 'pro_stock', name: 'Stock Management', nameKh: 'ការគ្រប់គ្រងស្តុក',
          indicator: 'Maintain the total stock in store and keep enough product available for sales',
          measurement: 'Stock in / stock out report',
          target: 'Never let the stock fall below 20%',
          targetPoint: 10,
          direction: 'points',
        },
        {
          id: 'pro_pump', name: 'Pump Management', nameKh: 'ការគ្រប់គ្រងស្ថានីយ៍បូម',
          indicator: 'Run the station according to the standard of the fuelling service',
          measurement: 'Based on transaction records and the daily HOC report',
          target: 'Monthly work process attendance is on time and customers are satisfied with the staff service',
          targetPoint: 5,
          direction: 'points',
        },
        {
          id: 'pro_working_process', name: 'Working Process', nameKh: 'ដំណើរការការងារ',
          indicator: 'Adherence to the processing procedure',
          measurement: 'Evaluation of the documentation and the weekly report from the BOA team',
          target: 'Less than 2 mistakes per quarter',
          targetPoint: 10,
          direction: 'points',
        },
        {
          id: 'pro_osh', name: 'OSH (Hygiene and Gardening)', nameKh: 'អនាម័យ និងសួនច្បារ',
          indicator: 'Maintain OSH, hygiene and gardening tasks; health and safety compliance',
          measurement: 'HOC reports',
          target: 'Receive a final rating from every monthly HOC report; the recommendations comply with the standard',
          targetPoint: 10,
          direction: 'points',
        }
      ]
    },
    {
      id: 'people', name: 'People', nameKh: 'បុគ្គលិក និងក្រុម', metrics: [
        {
          id: 'peo_culture', name: 'Working culture environment', nameKh: 'បរិស្ថានវប្បធម៌ការងារ',
          indicator: 'Focus on excellence in the working environment and culture by building a positive attitude, integrity and discipline',
          measurement: 'Collaboration: 80% of meetings attended (6/8); completed tasks backed by a written agreement',
          target: 'Maintain a positive, disciplined and safe working environment; zero conflicts caused by negative attitudes',
          targetPoint: 7,
          direction: 'points',
        },
        {
          id: 'peo_nurturing', name: 'Nurturing', nameKh: 'ការចិញ្ចឹមបីបាច់',
          indicator: 'Learning meetings, coaching and briefing',
          measurement: 'Conduct regular team meetings to update information and tasks, then track and update team members',
          target: 'Monthly team meeting; coaching and briefing provided to new and existing staff',
          targetPoint: 5,
          direction: 'points',
        },
        {
          id: 'peo_training', name: 'Training', nameKh: 'ការបណ្តុះបណ្តាល',
          indicator: 'Participate in all the training as requested',
          measurement: 'Attendance of the training session',
          target: 'Participate in every requested training session',
          targetPoint: 5,
          direction: 'points',
        }
      ]
    }
  ],
  active: true,
  isDefault: true
});

/* ---------- performance / scaling (see Perf.gs + StaffIndex.gs) ----------
 *
 * The app is designed for 10K-50K staff records. Two rules keep it inside the
 * Apps Script service limits:
 *
 *  1. Never send a whole sheet to the browser. The directory is served page by
 *     page (24 rows) from the packed `Staff Directory Index` sheet.
 *  2. Never read a whole sheet twice in one execution. Database.gs memoises
 *     every read, and Perf.gs keeps small/medium results in CacheService,
 *     stamped with a DATA_VERSION that every write bumps.
 *
 * DATA_CACHE_MAX_CHARS is deliberately conservative: CacheService documents
 * 100 KB per key and does not publish a total per script, so large payloads are
 * skipped instead of risking an eviction storm.
 */
const DATA_CACHE_TTL_SECONDS      = 300;
const DATA_CACHE_CHUNK_CHARS      = 90000;   // < the 100 KB per-key limit
const DATA_CACHE_MAX_CHARS        = 450000;  // do not cache bigger payloads
const STAFF_PAGE_DEFAULT_SIZE     = 50;      // 50 / 100 / 200 are offered in the UI
const STAFF_PAGE_SIZES            = Object.freeze([50, 100, 200]);
const STAFF_PAGE_MAX_SIZE         = 200;
const STAFF_OPTIONS_MAX           = 3000;
const REPORT_MAX_ROWS             = 2000;    // on-screen report rows; exports go further
const REPORT_EXPORT_MAX_ROWS      = 20000;   // Excel/PDF rows; CSV has no cap
const DASHBOARD_MAX_SCAN_ROWS     = 300000;
const DASHBOARD_CACHE_TTL_SECONDS = 300;
const DATA_LOCK_TIMEOUT_MS        = 15000;   // LockService wait for a write

/* Staff field vocabularies - the server validates writes against these. */
const STAFF_GENDERS = Object.freeze(['Male', 'Female', 'Other']);
const STAFF_SHIFTS = Object.freeze(['Morning', 'Afternoon', 'Night', 'Rotating', 'Off']);
const STAFF_EMPLOYMENT_TYPES = Object.freeze(['Full-Time', 'Part-Time', 'Contract', 'Intern', 'Temporary']);
const STAFF_EMPLOYMENT_STATUSES = Object.freeze(['Active', 'Inactive', 'On Leave', 'Probation', 'Resigned', 'Terminated']);

