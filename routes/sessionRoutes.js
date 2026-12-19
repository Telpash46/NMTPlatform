const express = require("express");
const router = express.Router();
const { serveCached } = require("../helpers/adminStats");
const computers = require("../controllers/computerController");
const { requireStaff, can } = require("../helpers/adminAuth");
const { requireSessionOwner, requireSelf } = require("../helpers/studentAuth");
const owner = requireSessionOwner();

const {
  startSession,
  saveAnswer,
  getSessionById,
  finishSession,
  getResult,
  updateBlock,
  reportFullscreenExit,
  finishBlock1,
  startBlock2,
  updateUserElectiveSubject,
} = require("../controllers/sessionController");

const {
  getAdminResults,
  getAdminResultDetails,
  deleteAdminResult,
  postMarkQuestionCorrectForAll,
  postRecalculateFinishedResults,
  postGradeQuestionForSession,
  postGradeQuestionPairForSession,
  postSetQuestionReviewForSession,
  postImportStudents,
  getAdminStudents,
  createStudent,
  updateStudent,
  deleteStudent,
  exportResultsXlsx,
  exportStudentCardsPdf,
  getExamSettings,
  postExamSettings,
  postExamCodes,
  getExamStatusPublic,
  getAdminActiveSessions,
  adminFinishActiveSession,
  adminPauseActiveSession,
  adminUnblockSession,
  adminSetTimer,
  getAdminStats,
  getPeriods,
  createPeriod,
  setCurrentPeriod,
  splitPeriodsByDate,
  updatePeriod,
  deletePeriod,
  moveRecordsToPeriod,
  bulkDeleteResults,
  bulkDeleteStudents,
  getAdminResultsLite,
  getRealtimeConfig,
  getStudentRealtimeConfig,
  exportAnswersXlsx,
  getAdminAccounts,
  createAdminAccount,
  updateAdminAccount,
  deleteAdminAccount,
} = require("../controllers/adminController");

router.get("/exam-status", getExamStatusPublic);

// «Розбір помилок» для учнів (діє лише коли його ввімкнено в адмінці, а тестування закрите)
const review = require("../controllers/reviewController");
router.post("/review/login", review.login);
router.post("/review/logout", review.logout);
router.get("/review/sessions", review.requireReview, review.listSessions);
router.get("/review/sessions/:id", review.requireReview, review.getSession);

// Усе під /admin/ — лише для адміністраторів, що увійшли; далі кожен маршрут вимагає право своєї ролі
// (див. helpers/adminAuth.js). Маршрути без can(...) доступні будь-якій ролі адмінки.
router.use("/admin", requireStaff);

router.post("/start-session", requireSelf, startSession);
router.post("/save-answer", owner, saveAnswer);
router.get("/session/:id", owner, getSessionById);
router.post("/finish-session", owner, finishSession);
router.get("/result/:sessionId", requireSessionOwner({ requireFinished: true }), getResult);
router.post("/update-block", owner, updateBlock);
router.post("/finish-block1", owner, finishBlock1);
router.post("/start-block2", owner, startBlock2);
router.post("/report-fullscreen-exit", owner, reportFullscreenExit);
router.post("/update-elective-subject", requireSelf, updateUserElectiveSubject);
router.get("/admin/stats", (req, res) => serveCached(req, res, getAdminStats, "stats"));
router.get("/admin/realtime-config", getRealtimeConfig);
router.post("/computer/register", computers.registerComputer);
router.post("/realtime/auth", computers.realtimeAuth);
router.post("/admin/computers/:id/reset", can("computers"), computers.resetComputerNumber);
router.get("/admin/computers", can("computers", "sessions.view"), computers.getComputers);
router.post("/admin/computers", can("computers"), computers.createComputer);
router.post("/admin/computers/:id", can("computers"), computers.updateComputer);
router.delete("/admin/computers/:id", can("computers"), computers.deleteComputer);
router.get("/admin/computer-groups", computers.getComputerGroups);
router.post("/admin/computer-groups", can("computers"), computers.createComputerGroup);
router.post("/admin/computer-groups/:id", can("computers"), computers.updateComputerGroup);
router.delete("/admin/computer-groups/:id", can("computers"), computers.deleteComputerGroup);
router.get("/realtime-config", getStudentRealtimeConfig);
router.get("/admin/periods", (req, res) => serveCached(req, res, getPeriods, "periods"));
router.post("/admin/periods", can("periods"), createPeriod);
router.post("/admin/periods/:id/current", can("periods"), setCurrentPeriod);
router.post("/admin/periods/split-by-date", can("periods"), splitPeriodsByDate);
router.post("/admin/periods/:id", can("periods"), updatePeriod);
router.delete("/admin/periods/:id", can("periods"), deletePeriod);
router.post("/admin/move", can("periods"), moveRecordsToPeriod);
router.post("/admin/results/bulk-delete", can("results.manage"), bulkDeleteResults);
router.post("/admin/students/bulk-delete", can("students"), bulkDeleteStudents);
router.get("/admin/results", can("results.view"), (req, res) => serveCached(req, res, getAdminResults, "results"));
router.get("/admin/results-lite", can("results.view"), (req, res) => serveCached(req, res, getAdminResultsLite, "resultslite"));
router.get("/admin/active-sessions", can("sessions.view"), getAdminActiveSessions);
router.post("/admin/active-sessions/:sessionId/finish", can("sessions"), adminFinishActiveSession);
router.post("/admin/active-sessions/:sessionId/pause", can("sessions"), adminPauseActiveSession);
router.post("/admin/active-sessions/:sessionId/unblock", can("sessions"), adminUnblockSession);
router.get("/admin/results/:sessionId/details", can("results.view"), (req, res) => serveCached(req, res, getAdminResultDetails, "details"));
router.post("/admin/results/:sessionId/grade-question", can("results.grade"), postGradeQuestionForSession);
router.post("/admin/results/:sessionId/grade-question-pair", can("results.grade"), postGradeQuestionPairForSession);
router.post("/admin/results/:sessionId/review-question", can("results.grade"), postSetQuestionReviewForSession);
router.delete("/admin/results/:sessionId", can("results.manage"), deleteAdminResult);
router.post("/admin/results/mark-question-correct", can("results.manage"), postMarkQuestionCorrectForAll);
router.post("/admin/results/recalculate-finished", can("results.manage"), postRecalculateFinishedResults);
router.post("/admin/students/import", can("students"), postImportStudents);
router.get("/admin/students", can("students"), (req, res) => serveCached(req, res, getAdminStudents, "students"));
// після /admin/students/import та /admin/students/bulk-delete, щоб :id їх не перехопив
router.post("/admin/students", can("students"), createStudent);
router.post("/admin/students/:id", can("students"), updateStudent);
router.delete("/admin/students/:id", can("students"), deleteStudent);
router.get("/admin/admins", can("admins"), getAdminAccounts);
router.post("/admin/admins", can("admins"), createAdminAccount);
router.post("/admin/admins/:id", can("admins"), updateAdminAccount);
router.delete("/admin/admins/:id", can("admins"), deleteAdminAccount);
router.post("/admin/export/student-cards.pdf", can("students"), exportStudentCardsPdf);
router.get("/admin/export/results.xlsx", can("results.view"), exportResultsXlsx);
router.get("/admin/export/answers.xlsx", can("results.view"), exportAnswersXlsx);
router.get("/admin/exam-settings", getExamSettings);
router.post("/admin/exam-settings", can("exam"), postExamSettings);
router.post("/admin/exam-codes", can("exam.config"), postExamCodes);
router.post("/admin/set-timer", can("sessions"), adminSetTimer);

// «Створення тестів»: варіанти та питання, створені вручну в адмінці
const testBuilder = require("../controllers/testBuilderController");
router.get("/admin/test-builder/variants", can("tests", "exam"), testBuilder.listVariants);
router.post("/admin/test-builder/variants", can("tests"), testBuilder.createVariant);
router.patch("/admin/test-builder/variants/:number", can("tests"), testBuilder.updateVariant);
router.delete("/admin/test-builder/variants/:number", can("tests"), testBuilder.deleteVariant);
const imageUpload = require("../controllers/imageUploadController");
router.post(
  "/admin/test-builder/images",
  can("tests"),
  express.raw({ type: "image/*", limit: imageUpload.MAX_IMAGE_BYTES }),
  imageUpload.uploadImage
);
router.post(
  "/admin/test-builder/import/parse",
  can("tests"),
  express.raw({
    type: [
      "application/pdf",
      "application/msword",
      "application/vnd.ms-word",
      "application/x-msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/octet-stream",
      "text/plain",
    ],
    limit: testBuilder.MAX_IMPORT_BYTES,
  }),
  testBuilder.parseImportedDocument
);
router.post("/admin/test-builder/import/questions", can("tests"), testBuilder.importQuestions);
router.get("/admin/test-builder/questions", can("tests"), testBuilder.listQuestions);
router.post("/admin/test-builder/questions", can("tests"), testBuilder.createQuestion);
router.post("/admin/test-builder/questions/reorder", can("tests"), testBuilder.reorderQuestions);
router.post("/admin/test-builder/questions/:id/duplicate", can("tests"), testBuilder.duplicateQuestion);
router.put("/admin/test-builder/questions/:id", can("tests"), testBuilder.updateQuestion);
router.delete("/admin/test-builder/questions/:id", can("tests"), testBuilder.deleteQuestion);

module.exports = router;