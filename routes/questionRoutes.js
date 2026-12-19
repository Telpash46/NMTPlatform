const express = require("express");
const router = express.Router();

const { getQuestions } = require("../controllers/questionController");

const { requireSessionOwner } = require("../helpers/studentAuth");

router.get("/questions", requireSessionOwner(), getQuestions);

module.exports = router;