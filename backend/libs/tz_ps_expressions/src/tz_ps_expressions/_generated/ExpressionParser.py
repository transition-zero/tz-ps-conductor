# Generated from Expression.g4 by ANTLR 4.13.2
# encoding: utf-8
from antlr4 import *
from io import StringIO
import sys
if sys.version_info[1] > 5:
	from typing import TextIO
else:
	from typing.io import TextIO

def serializedATN():
    return [
        4,1,27,160,2,0,7,0,2,1,7,1,2,2,7,2,2,3,7,3,2,4,7,4,2,5,7,5,2,6,7,
        6,2,7,7,7,2,8,7,8,2,9,7,9,2,10,7,10,2,11,7,11,2,12,7,12,2,13,7,13,
        2,14,7,14,1,0,1,0,1,0,1,0,1,0,1,1,1,1,1,1,5,1,39,8,1,10,1,12,1,42,
        9,1,1,2,1,2,1,2,5,2,47,8,2,10,2,12,2,50,9,2,1,3,1,3,1,3,1,3,1,3,
        1,3,1,3,1,3,1,3,1,3,3,3,62,8,3,3,3,64,8,3,1,4,1,4,1,4,1,4,5,4,70,
        8,4,10,4,12,4,73,9,4,3,4,75,8,4,1,4,1,4,1,5,1,5,1,5,1,5,3,5,83,8,
        5,1,6,3,6,86,8,6,1,6,1,6,1,6,1,6,3,6,92,8,6,3,6,94,8,6,1,7,1,7,1,
        7,1,7,1,7,5,7,101,8,7,10,7,12,7,104,9,7,3,7,106,8,7,1,7,1,7,1,8,
        1,8,1,8,5,8,113,8,8,10,8,12,8,116,9,8,1,9,1,9,1,9,3,9,121,8,9,1,
        9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,1,9,3,9,136,8,9,1,
        10,1,10,1,10,1,10,5,10,142,8,10,10,10,12,10,145,9,10,1,10,1,10,1,
        11,3,11,150,8,11,1,11,1,11,1,12,1,12,1,13,1,13,1,14,1,14,1,14,0,
        0,15,0,2,4,6,8,10,12,14,16,18,20,22,24,26,28,0,6,1,0,12,13,1,0,14,
        15,1,0,7,10,2,0,1,3,23,23,2,0,1,3,22,24,2,0,5,5,7,11,167,0,30,1,
        0,0,0,2,35,1,0,0,0,4,43,1,0,0,0,6,63,1,0,0,0,8,65,1,0,0,0,10,82,
        1,0,0,0,12,85,1,0,0,0,14,95,1,0,0,0,16,109,1,0,0,0,18,117,1,0,0,
        0,20,137,1,0,0,0,22,149,1,0,0,0,24,153,1,0,0,0,26,155,1,0,0,0,28,
        157,1,0,0,0,30,31,3,2,1,0,31,32,3,28,14,0,32,33,3,2,1,0,33,34,5,
        0,0,1,34,1,1,0,0,0,35,40,3,4,2,0,36,37,7,0,0,0,37,39,3,4,2,0,38,
        36,1,0,0,0,39,42,1,0,0,0,40,38,1,0,0,0,40,41,1,0,0,0,41,3,1,0,0,
        0,42,40,1,0,0,0,43,48,3,6,3,0,44,45,7,1,0,0,45,47,3,6,3,0,46,44,
        1,0,0,0,47,50,1,0,0,0,48,46,1,0,0,0,48,49,1,0,0,0,49,5,1,0,0,0,50,
        48,1,0,0,0,51,52,5,13,0,0,52,64,3,6,3,0,53,64,5,22,0,0,54,55,5,16,
        0,0,55,56,3,2,1,0,56,57,5,17,0,0,57,64,1,0,0,0,58,61,3,24,12,0,59,
        62,3,8,4,0,60,62,3,12,6,0,61,59,1,0,0,0,61,60,1,0,0,0,62,64,1,0,
        0,0,63,51,1,0,0,0,63,53,1,0,0,0,63,54,1,0,0,0,63,58,1,0,0,0,64,7,
        1,0,0,0,65,74,5,16,0,0,66,71,3,10,5,0,67,68,5,20,0,0,68,70,3,10,
        5,0,69,67,1,0,0,0,70,73,1,0,0,0,71,69,1,0,0,0,71,72,1,0,0,0,72,75,
        1,0,0,0,73,71,1,0,0,0,74,66,1,0,0,0,74,75,1,0,0,0,75,76,1,0,0,0,
        76,77,5,17,0,0,77,9,1,0,0,0,78,79,5,4,0,0,79,80,5,11,0,0,80,83,3,
        24,12,0,81,83,3,2,1,0,82,78,1,0,0,0,82,81,1,0,0,0,83,11,1,0,0,0,
        84,86,3,14,7,0,85,84,1,0,0,0,85,86,1,0,0,0,86,93,1,0,0,0,87,88,5,
        21,0,0,88,91,3,24,12,0,89,90,5,21,0,0,90,92,3,24,12,0,91,89,1,0,
        0,0,91,92,1,0,0,0,92,94,1,0,0,0,93,87,1,0,0,0,93,94,1,0,0,0,94,13,
        1,0,0,0,95,105,5,18,0,0,96,106,3,16,8,0,97,102,3,18,9,0,98,99,5,
        20,0,0,99,101,3,18,9,0,100,98,1,0,0,0,101,104,1,0,0,0,102,100,1,
        0,0,0,102,103,1,0,0,0,103,106,1,0,0,0,104,102,1,0,0,0,105,96,1,0,
        0,0,105,97,1,0,0,0,106,107,1,0,0,0,107,108,5,19,0,0,108,15,1,0,0,
        0,109,114,5,24,0,0,110,111,5,20,0,0,111,113,5,24,0,0,112,110,1,0,
        0,0,113,116,1,0,0,0,114,112,1,0,0,0,114,115,1,0,0,0,115,17,1,0,0,
        0,116,114,1,0,0,0,117,120,3,24,12,0,118,119,5,21,0,0,119,121,3,24,
        12,0,120,118,1,0,0,0,120,121,1,0,0,0,121,135,1,0,0,0,122,123,5,11,
        0,0,123,136,3,26,13,0,124,125,5,6,0,0,125,136,3,26,13,0,126,127,
        7,2,0,0,127,136,3,22,11,0,128,129,5,1,0,0,129,136,3,20,10,0,130,
        131,5,2,0,0,131,132,5,1,0,0,132,136,3,20,10,0,133,134,5,3,0,0,134,
        136,3,26,13,0,135,122,1,0,0,0,135,124,1,0,0,0,135,126,1,0,0,0,135,
        128,1,0,0,0,135,130,1,0,0,0,135,133,1,0,0,0,136,19,1,0,0,0,137,138,
        5,16,0,0,138,143,3,26,13,0,139,140,5,20,0,0,140,142,3,26,13,0,141,
        139,1,0,0,0,142,145,1,0,0,0,143,141,1,0,0,0,143,144,1,0,0,0,144,
        146,1,0,0,0,145,143,1,0,0,0,146,147,5,17,0,0,147,21,1,0,0,0,148,
        150,5,13,0,0,149,148,1,0,0,0,149,150,1,0,0,0,150,151,1,0,0,0,151,
        152,5,22,0,0,152,23,1,0,0,0,153,154,7,3,0,0,154,25,1,0,0,0,155,156,
        7,4,0,0,156,27,1,0,0,0,157,158,7,5,0,0,158,29,1,0,0,0,17,40,48,61,
        63,71,74,82,85,91,93,102,105,114,120,135,143,149
    ]

class ExpressionParser ( Parser ):

    grammarFileName = "Expression.g4"

    atn = ATNDeserializer().deserialize(serializedATN())

    decisionsToDFA = [ DFA(ds, i) for i, ds in enumerate(atn.decisionToState) ]

    sharedContextCache = PredictionContextCache()

    literalNames = [ "<INVALID>", "'in'", "'not'", "'like'", "'over'", "'=='", 
                     "'!='", "'<='", "'>='", "'>'", "'<'", "'='", "'+'", 
                     "'-'", "'*'", "'/'", "'('", "')'", "'['", "']'", "','", 
                     "'.'" ]

    symbolicNames = [ "<INVALID>", "IN", "NOT", "LIKE", "OVER", "EQ", "NE", 
                      "LE", "GE", "GT", "LT", "ASSIGN", "PLUS", "MINUS", 
                      "STAR", "SLASH", "LPAR", "RPAR", "LSQB", "RSQB", "COMMA", 
                      "DOT", "NUMBER", "WORD", "STRING", "OPEN_STRING", 
                      "WS", "UNREADABLE" ]

    RULE_constraint = 0
    RULE_expression = 1
    RULE_term = 2
    RULE_factor = 3
    RULE_arguments = 4
    RULE_argument = 5
    RULE_reference = 6
    RULE_selection = 7
    RULE_names = 8
    RULE_filter = 9
    RULE_values = 10
    RULE_number = 11
    RULE_name = 12
    RULE_value = 13
    RULE_sense = 14

    ruleNames =  [ "constraint", "expression", "term", "factor", "arguments", 
                   "argument", "reference", "selection", "names", "filter", 
                   "values", "number", "name", "value", "sense" ]

    EOF = Token.EOF
    IN=1
    NOT=2
    LIKE=3
    OVER=4
    EQ=5
    NE=6
    LE=7
    GE=8
    GT=9
    LT=10
    ASSIGN=11
    PLUS=12
    MINUS=13
    STAR=14
    SLASH=15
    LPAR=16
    RPAR=17
    LSQB=18
    RSQB=19
    COMMA=20
    DOT=21
    NUMBER=22
    WORD=23
    STRING=24
    OPEN_STRING=25
    WS=26
    UNREADABLE=27

    def __init__(self, input:TokenStream, output:TextIO = sys.stdout):
        super().__init__(input, output)
        self.checkVersion("4.13.2")
        self._interp = ParserATNSimulator(self, self.atn, self.decisionsToDFA, self.sharedContextCache)
        self._predicates = None




    class ConstraintContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def expression(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.ExpressionContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.ExpressionContext,i)


        def sense(self):
            return self.getTypedRuleContext(ExpressionParser.SenseContext,0)


        def EOF(self):
            return self.getToken(ExpressionParser.EOF, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_constraint




    def constraint(self):

        localctx = ExpressionParser.ConstraintContext(self, self._ctx, self.state)
        self.enterRule(localctx, 0, self.RULE_constraint)
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 30
            self.expression()
            self.state = 31
            self.sense()
            self.state = 32
            self.expression()
            self.state = 33
            self.match(ExpressionParser.EOF)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ExpressionContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def term(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.TermContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.TermContext,i)


        def PLUS(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.PLUS)
            else:
                return self.getToken(ExpressionParser.PLUS, i)

        def MINUS(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.MINUS)
            else:
                return self.getToken(ExpressionParser.MINUS, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_expression




    def expression(self):

        localctx = ExpressionParser.ExpressionContext(self, self._ctx, self.state)
        self.enterRule(localctx, 2, self.RULE_expression)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 35
            self.term()
            self.state = 40
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==12 or _la==13:
                self.state = 36
                _la = self._input.LA(1)
                if not(_la==12 or _la==13):
                    self._errHandler.recoverInline(self)
                else:
                    self._errHandler.reportMatch(self)
                    self.consume()
                self.state = 37
                self.term()
                self.state = 42
                self._errHandler.sync(self)
                _la = self._input.LA(1)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class TermContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def factor(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.FactorContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.FactorContext,i)


        def STAR(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.STAR)
            else:
                return self.getToken(ExpressionParser.STAR, i)

        def SLASH(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.SLASH)
            else:
                return self.getToken(ExpressionParser.SLASH, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_term




    def term(self):

        localctx = ExpressionParser.TermContext(self, self._ctx, self.state)
        self.enterRule(localctx, 4, self.RULE_term)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 43
            self.factor()
            self.state = 48
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==14 or _la==15:
                self.state = 44
                _la = self._input.LA(1)
                if not(_la==14 or _la==15):
                    self._errHandler.recoverInline(self)
                else:
                    self._errHandler.reportMatch(self)
                    self.consume()
                self.state = 45
                self.factor()
                self.state = 50
                self._errHandler.sync(self)
                _la = self._input.LA(1)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class FactorContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def MINUS(self):
            return self.getToken(ExpressionParser.MINUS, 0)

        def factor(self):
            return self.getTypedRuleContext(ExpressionParser.FactorContext,0)


        def NUMBER(self):
            return self.getToken(ExpressionParser.NUMBER, 0)

        def LPAR(self):
            return self.getToken(ExpressionParser.LPAR, 0)

        def expression(self):
            return self.getTypedRuleContext(ExpressionParser.ExpressionContext,0)


        def RPAR(self):
            return self.getToken(ExpressionParser.RPAR, 0)

        def name(self):
            return self.getTypedRuleContext(ExpressionParser.NameContext,0)


        def arguments(self):
            return self.getTypedRuleContext(ExpressionParser.ArgumentsContext,0)


        def reference(self):
            return self.getTypedRuleContext(ExpressionParser.ReferenceContext,0)


        def getRuleIndex(self):
            return ExpressionParser.RULE_factor




    def factor(self):

        localctx = ExpressionParser.FactorContext(self, self._ctx, self.state)
        self.enterRule(localctx, 6, self.RULE_factor)
        try:
            self.state = 63
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [13]:
                self.enterOuterAlt(localctx, 1)
                self.state = 51
                self.match(ExpressionParser.MINUS)
                self.state = 52
                self.factor()
                pass
            elif token in [22]:
                self.enterOuterAlt(localctx, 2)
                self.state = 53
                self.match(ExpressionParser.NUMBER)
                pass
            elif token in [16]:
                self.enterOuterAlt(localctx, 3)
                self.state = 54
                self.match(ExpressionParser.LPAR)
                self.state = 55
                self.expression()
                self.state = 56
                self.match(ExpressionParser.RPAR)
                pass
            elif token in [1, 2, 3, 23]:
                self.enterOuterAlt(localctx, 4)
                self.state = 58
                self.name()
                self.state = 61
                self._errHandler.sync(self)
                token = self._input.LA(1)
                if token in [16]:
                    self.state = 59
                    self.arguments()
                    pass
                elif token in [-1, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18, 20, 21]:
                    self.state = 60
                    self.reference()
                    pass
                else:
                    raise NoViableAltException(self)

                pass
            else:
                raise NoViableAltException(self)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ArgumentsContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def LPAR(self):
            return self.getToken(ExpressionParser.LPAR, 0)

        def RPAR(self):
            return self.getToken(ExpressionParser.RPAR, 0)

        def argument(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.ArgumentContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.ArgumentContext,i)


        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_arguments




    def arguments(self):

        localctx = ExpressionParser.ArgumentsContext(self, self._ctx, self.state)
        self.enterRule(localctx, 8, self.RULE_arguments)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 65
            self.match(ExpressionParser.LPAR)
            self.state = 74
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if (((_la) & ~0x3f) == 0 and ((1 << _la) & 12656670) != 0):
                self.state = 66
                self.argument()
                self.state = 71
                self._errHandler.sync(self)
                _la = self._input.LA(1)
                while _la==20:
                    self.state = 67
                    self.match(ExpressionParser.COMMA)
                    self.state = 68
                    self.argument()
                    self.state = 73
                    self._errHandler.sync(self)
                    _la = self._input.LA(1)



            self.state = 76
            self.match(ExpressionParser.RPAR)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ArgumentContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def OVER(self):
            return self.getToken(ExpressionParser.OVER, 0)

        def ASSIGN(self):
            return self.getToken(ExpressionParser.ASSIGN, 0)

        def name(self):
            return self.getTypedRuleContext(ExpressionParser.NameContext,0)


        def expression(self):
            return self.getTypedRuleContext(ExpressionParser.ExpressionContext,0)


        def getRuleIndex(self):
            return ExpressionParser.RULE_argument




    def argument(self):

        localctx = ExpressionParser.ArgumentContext(self, self._ctx, self.state)
        self.enterRule(localctx, 10, self.RULE_argument)
        try:
            self.state = 82
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [4]:
                self.enterOuterAlt(localctx, 1)
                self.state = 78
                self.match(ExpressionParser.OVER)
                self.state = 79
                self.match(ExpressionParser.ASSIGN)
                self.state = 80
                self.name()
                pass
            elif token in [1, 2, 3, 13, 16, 22, 23]:
                self.enterOuterAlt(localctx, 2)
                self.state = 81
                self.expression()
                pass
            else:
                raise NoViableAltException(self)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ReferenceContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def selection(self):
            return self.getTypedRuleContext(ExpressionParser.SelectionContext,0)


        def DOT(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.DOT)
            else:
                return self.getToken(ExpressionParser.DOT, i)

        def name(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.NameContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.NameContext,i)


        def getRuleIndex(self):
            return ExpressionParser.RULE_reference




    def reference(self):

        localctx = ExpressionParser.ReferenceContext(self, self._ctx, self.state)
        self.enterRule(localctx, 12, self.RULE_reference)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 85
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==18:
                self.state = 84
                self.selection()


            self.state = 93
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==21:
                self.state = 87
                self.match(ExpressionParser.DOT)
                self.state = 88
                self.name()
                self.state = 91
                self._errHandler.sync(self)
                _la = self._input.LA(1)
                if _la==21:
                    self.state = 89
                    self.match(ExpressionParser.DOT)
                    self.state = 90
                    self.name()




        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class SelectionContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def LSQB(self):
            return self.getToken(ExpressionParser.LSQB, 0)

        def RSQB(self):
            return self.getToken(ExpressionParser.RSQB, 0)

        def names(self):
            return self.getTypedRuleContext(ExpressionParser.NamesContext,0)


        def filter_(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.FilterContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.FilterContext,i)


        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_selection




    def selection(self):

        localctx = ExpressionParser.SelectionContext(self, self._ctx, self.state)
        self.enterRule(localctx, 14, self.RULE_selection)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 95
            self.match(ExpressionParser.LSQB)
            self.state = 105
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [24]:
                self.state = 96
                self.names()
                pass
            elif token in [1, 2, 3, 23]:
                self.state = 97
                self.filter_()
                self.state = 102
                self._errHandler.sync(self)
                _la = self._input.LA(1)
                while _la==20:
                    self.state = 98
                    self.match(ExpressionParser.COMMA)
                    self.state = 99
                    self.filter_()
                    self.state = 104
                    self._errHandler.sync(self)
                    _la = self._input.LA(1)

                pass
            else:
                raise NoViableAltException(self)

            self.state = 107
            self.match(ExpressionParser.RSQB)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class NamesContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def STRING(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.STRING)
            else:
                return self.getToken(ExpressionParser.STRING, i)

        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_names




    def names(self):

        localctx = ExpressionParser.NamesContext(self, self._ctx, self.state)
        self.enterRule(localctx, 16, self.RULE_names)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 109
            self.match(ExpressionParser.STRING)
            self.state = 114
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==20:
                self.state = 110
                self.match(ExpressionParser.COMMA)
                self.state = 111
                self.match(ExpressionParser.STRING)
                self.state = 116
                self._errHandler.sync(self)
                _la = self._input.LA(1)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class FilterContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def name(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.NameContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.NameContext,i)


        def ASSIGN(self):
            return self.getToken(ExpressionParser.ASSIGN, 0)

        def value(self):
            return self.getTypedRuleContext(ExpressionParser.ValueContext,0)


        def NE(self):
            return self.getToken(ExpressionParser.NE, 0)

        def number(self):
            return self.getTypedRuleContext(ExpressionParser.NumberContext,0)


        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def values(self):
            return self.getTypedRuleContext(ExpressionParser.ValuesContext,0)


        def NOT(self):
            return self.getToken(ExpressionParser.NOT, 0)

        def LIKE(self):
            return self.getToken(ExpressionParser.LIKE, 0)

        def DOT(self):
            return self.getToken(ExpressionParser.DOT, 0)

        def LT(self):
            return self.getToken(ExpressionParser.LT, 0)

        def LE(self):
            return self.getToken(ExpressionParser.LE, 0)

        def GT(self):
            return self.getToken(ExpressionParser.GT, 0)

        def GE(self):
            return self.getToken(ExpressionParser.GE, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_filter




    def filter_(self):

        localctx = ExpressionParser.FilterContext(self, self._ctx, self.state)
        self.enterRule(localctx, 18, self.RULE_filter)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 117
            self.name()
            self.state = 120
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==21:
                self.state = 118
                self.match(ExpressionParser.DOT)
                self.state = 119
                self.name()


            self.state = 135
            self._errHandler.sync(self)
            token = self._input.LA(1)
            if token in [11]:
                self.state = 122
                self.match(ExpressionParser.ASSIGN)
                self.state = 123
                self.value()
                pass
            elif token in [6]:
                self.state = 124
                self.match(ExpressionParser.NE)
                self.state = 125
                self.value()
                pass
            elif token in [7, 8, 9, 10]:
                self.state = 126
                _la = self._input.LA(1)
                if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 1920) != 0)):
                    self._errHandler.recoverInline(self)
                else:
                    self._errHandler.reportMatch(self)
                    self.consume()
                self.state = 127
                self.number()
                pass
            elif token in [1]:
                self.state = 128
                self.match(ExpressionParser.IN)
                self.state = 129
                self.values()
                pass
            elif token in [2]:
                self.state = 130
                self.match(ExpressionParser.NOT)
                self.state = 131
                self.match(ExpressionParser.IN)
                self.state = 132
                self.values()
                pass
            elif token in [3]:
                self.state = 133
                self.match(ExpressionParser.LIKE)
                self.state = 134
                self.value()
                pass
            else:
                raise NoViableAltException(self)

        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ValuesContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def LPAR(self):
            return self.getToken(ExpressionParser.LPAR, 0)

        def value(self, i:int=None):
            if i is None:
                return self.getTypedRuleContexts(ExpressionParser.ValueContext)
            else:
                return self.getTypedRuleContext(ExpressionParser.ValueContext,i)


        def RPAR(self):
            return self.getToken(ExpressionParser.RPAR, 0)

        def COMMA(self, i:int=None):
            if i is None:
                return self.getTokens(ExpressionParser.COMMA)
            else:
                return self.getToken(ExpressionParser.COMMA, i)

        def getRuleIndex(self):
            return ExpressionParser.RULE_values




    def values(self):

        localctx = ExpressionParser.ValuesContext(self, self._ctx, self.state)
        self.enterRule(localctx, 20, self.RULE_values)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 137
            self.match(ExpressionParser.LPAR)
            self.state = 138
            self.value()
            self.state = 143
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            while _la==20:
                self.state = 139
                self.match(ExpressionParser.COMMA)
                self.state = 140
                self.value()
                self.state = 145
                self._errHandler.sync(self)
                _la = self._input.LA(1)

            self.state = 146
            self.match(ExpressionParser.RPAR)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class NumberContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def NUMBER(self):
            return self.getToken(ExpressionParser.NUMBER, 0)

        def MINUS(self):
            return self.getToken(ExpressionParser.MINUS, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_number




    def number(self):

        localctx = ExpressionParser.NumberContext(self, self._ctx, self.state)
        self.enterRule(localctx, 22, self.RULE_number)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 149
            self._errHandler.sync(self)
            _la = self._input.LA(1)
            if _la==13:
                self.state = 148
                self.match(ExpressionParser.MINUS)


            self.state = 151
            self.match(ExpressionParser.NUMBER)
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class NameContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def WORD(self):
            return self.getToken(ExpressionParser.WORD, 0)

        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def NOT(self):
            return self.getToken(ExpressionParser.NOT, 0)

        def LIKE(self):
            return self.getToken(ExpressionParser.LIKE, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_name




    def name(self):

        localctx = ExpressionParser.NameContext(self, self._ctx, self.state)
        self.enterRule(localctx, 24, self.RULE_name)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 153
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 8388622) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class ValueContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def STRING(self):
            return self.getToken(ExpressionParser.STRING, 0)

        def WORD(self):
            return self.getToken(ExpressionParser.WORD, 0)

        def NUMBER(self):
            return self.getToken(ExpressionParser.NUMBER, 0)

        def IN(self):
            return self.getToken(ExpressionParser.IN, 0)

        def NOT(self):
            return self.getToken(ExpressionParser.NOT, 0)

        def LIKE(self):
            return self.getToken(ExpressionParser.LIKE, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_value




    def value(self):

        localctx = ExpressionParser.ValueContext(self, self._ctx, self.state)
        self.enterRule(localctx, 26, self.RULE_value)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 155
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 29360142) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx


    class SenseContext(ParserRuleContext):
        __slots__ = 'parser'

        def __init__(self, parser, parent:ParserRuleContext=None, invokingState:int=-1):
            super().__init__(parent, invokingState)
            self.parser = parser

        def EQ(self):
            return self.getToken(ExpressionParser.EQ, 0)

        def LE(self):
            return self.getToken(ExpressionParser.LE, 0)

        def GE(self):
            return self.getToken(ExpressionParser.GE, 0)

        def GT(self):
            return self.getToken(ExpressionParser.GT, 0)

        def LT(self):
            return self.getToken(ExpressionParser.LT, 0)

        def ASSIGN(self):
            return self.getToken(ExpressionParser.ASSIGN, 0)

        def getRuleIndex(self):
            return ExpressionParser.RULE_sense




    def sense(self):

        localctx = ExpressionParser.SenseContext(self, self._ctx, self.state)
        self.enterRule(localctx, 28, self.RULE_sense)
        self._la = 0 # Token type
        try:
            self.enterOuterAlt(localctx, 1)
            self.state = 157
            _la = self._input.LA(1)
            if not((((_la) & ~0x3f) == 0 and ((1 << _la) & 4000) != 0)):
                self._errHandler.recoverInline(self)
            else:
                self._errHandler.reportMatch(self)
                self.consume()
        except RecognitionException as re:
            localctx.exception = re
            self._errHandler.reportError(self, re)
            self._errHandler.recover(self, re)
        finally:
            self.exitRule()
        return localctx





