import { Router, type IRouter } from "express";
import healthRouter from "./health";
import usersRouter from "./users";
import teamsRouter from "./teams";
import sessionsRouter from "./sessions";
import crewRowsRouter from "./crew-rows";
import rowerProfileRouter from "./rower-profile";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/users", usersRouter);
router.use("/users/me/rower-profile", rowerProfileRouter);
router.use("/teams", teamsRouter);
router.use("/sessions", sessionsRouter);
router.use("/crew-rows", crewRowsRouter);

export default router;
