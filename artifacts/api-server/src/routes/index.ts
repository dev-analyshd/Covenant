import { Router, type IRouter } from "express";
import healthRouter from "./health";
import proveRouter from "./prove";
import aspRouter from "./asp";
import exportRouter from "./export";
import vaspRouter from "./vasp";
import demoRouter from "./demo";

const router: IRouter = Router();

router.use(healthRouter);
router.use(proveRouter);
router.use(aspRouter);
router.use(exportRouter);
router.use(vaspRouter);
router.use(demoRouter);

export default router;
