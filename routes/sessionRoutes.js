const express = require("express");
const router = express.Router();
const { serveCached } = require("../helpers/adminStats");
const computers = require("../controllers/computerController");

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

router.post("/start-session", startSession);
router.post("/save-answer", saveAnswer);
router.get("/session/:id", getSessionById);
router.post("/finish-session", finishSession);
router.get("/result/:sessionId", getResult);
router.post("/update-block", updateBlock);
router.post("/finish-block1", finishBlock1);
router.post("/start-block2", startBlock2);
router.post("/report-fullscreen-exit", reportFullscreenExit);
router.post("/update-elective-subject", updateUserElectiveSubject);
router.get("/admin/stats", (req, res) => serveCached(req, res, getAdminStats, "stats"));
router.get("/admin/realtime-config", getRealtimeConfig);
router.post("/computer/register", computers.registerComputer);
router.post("/realtime/auth", computers.realtimeAuth);
router.post("/admin/computers/:id/reset", computers.resetComputerNumber);
router.get("/admin/computers", computers.getComputers);
router.post("/admin/computers", computers.createComputer);
router.post("/admin/computers/:id", computers.updateComputer);
router.delete("/admin/computers/:id", computers.deleteComputer);
router.get("/admin/computer-groups", computers.getComputerGroups);
router.post("/admin/computer-groups", computers.createComputerGroup);
router.post("/admin/computer-groups/:id", computers.updateComputerGroup);
router.delete("/admin/computer-groups/:id", computers.deleteComputerGroup);
router.get("/realtime-config", getStudentRealtimeConfig);
router.get("/admin/periods", (req, res) => serveCached(req, res, getPeriods, "periods"));
router.post("/admin/periods", createPeriod);
router.post("/admin/periods/:id/current", setCurrentPeriod);
router.post("/admin/periods/split-by-date", splitPeriodsByDate);
router.post("/admin/periods/:id", updatePeriod);
router.delete("/admin/periods/:id", deletePeriod);
router.post("/admin/move", moveRecordsToPeriod);
router.post("/admin/results/bulk-delete", bulkDeleteResults);
router.post("/admin/students/bulk-delete", bulkDeleteStudents);
router.get("/admin/results", (req, res) => serveCached(req, res, getAdminResults, "results"));
router.get("/admin/results-lite", (req, res) => serveCached(req, res, getAdminResultsLite, "resultslite"));
router.get("/admin/active-sessions", getAdminActiveSessions);
router.post("/admin/active-sessions/:sessionId/finish", adminFinishActiveSession);
router.get("/admin/results/:sessionId/details", (req, res) => serveCached(req, res, getAdminResultDetails, "details"));
router.post("/admin/results/:sessionId/grade-question", postGradeQuestionForSession);
router.post("/admin/results/:sessionId/grade-question-pair", postGradeQuestionPairForSession);
router.post("/admin/results/:sessionId/review-question", postSetQuestionReviewForSession);
router.delete("/admin/results/:sessionId", deleteAdminResult);
router.post("/admin/results/mark-question-correct", postMarkQuestionCorrectForAll);
router.post("/admin/results/recalculate-finished", postRecalculateFinishedResults);
router.post("/admin/students/import", postImportStudents);
router.get("/admin/students", (req, res) => serveCached(req, res, getAdminStudents, "students"));
// після /admin/students/import та /admin/students/bulk-delete, щоб :id їх не перехопив
router.post("/admin/students", createStudent);
router.post("/admin/students/:id", updateStudent);
router.delete("/admin/students/:id", deleteStudent);
router.get("/admin/admins", getAdminAccounts);
router.post("/admin/admins", createAdminAccount);
router.post("/admin/admins/:id", updateAdminAccount);
router.delete("/admin/admins/:id", deleteAdminAccount);
router.post("/admin/export/student-cards.pdf", exportStudentCardsPdf);
router.get("/admin/export/results.xlsx", exportResultsXlsx);
router.get("/admin/export/answers.xlsx", exportAnswersXlsx);
router.get("/admin/exam-settings", getExamSettings);
router.post("/admin/exam-settings", postExamSettings);
router.post("/admin/exam-codes", postExamCodes);
router.post("/admin/set-timer", adminSetTimer);

// «Створення тестів»: варіанти та питання, створені вручну в адмінці
const testBuilder = require("../controllers/testBuilderController");
router.get("/admin/test-builder/variants", testBuilder.listVariants);
router.post("/admin/test-builder/variants", testBuilder.createVariant);
router.patch("/admin/test-builder/variants/:number", testBuilder.updateVariant);
router.delete("/admin/test-builder/variants/:number", testBuilder.deleteVariant);
router.get("/admin/test-builder/questions", testBuilder.listQuestions);
router.post("/admin/test-builder/questions", testBuilder.createQuestion);
router.post("/admin/test-builder/questions/reorder", testBuilder.reorderQuestions);
router.post("/admin/test-builder/questions/:id/duplicate", testBuilder.duplicateQuestion);
router.put("/admin/test-builder/questions/:id", testBuilder.updateQuestion);
router.delete("/admin/test-builder/questions/:id", testBuilder.deleteQuestion);

module.exports = router;